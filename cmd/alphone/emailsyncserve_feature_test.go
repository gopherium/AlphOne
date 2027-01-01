// SPDX-License-Identifier: Elastic-2.0

package main

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/cucumber/godog"
	"github.com/jackc/pgx/v5"

	"github.com/gopherium/alphone/plugins/email/microsoft/microsofttest"
)

// soonTimeout bounds how long a scenario waits for what AlphOne does by itself.
const soonTimeout = 20 * time.Second

// databaseTime reads the time of the database.
const databaseTime = "SELECT clock_timestamp()"

// finishedRounds reports whether every connected mailbox finished a round that began at a time or later.
const finishedRounds = `SELECT coalesce(bool_and(coalesce(last_polled_at >= $1, false)), false)
	FROM plugin_email.mailbox_connections`

// mailsAndLease counts the mails a workspace stores and reports whether a server reads its mailbox now.
const mailsAndLease = `SELECT (SELECT count(*) FROM plugin_email.messages WHERE tenant_id = $1),
	EXISTS (SELECT FROM plugin_email.mailbox_connections WHERE tenant_id = $1 AND lease_token IS NOT NULL)`

// lockConnections keeps every server from reading a mailbox until its transaction ends.
const lockConnections = "SELECT FROM plugin_email.mailbox_connections FOR UPDATE"

// recordClaims makes the database keep the time of every look for a mailbox to read, one that finds none included.
const recordClaims = `CREATE TABLE public.mailbox_claims (claimed_at timestamptz NOT NULL DEFAULT clock_timestamp());
	CREATE FUNCTION public.record_mailbox_claim() RETURNS trigger LANGUAGE plpgsql AS
		'BEGIN INSERT INTO public.mailbox_claims DEFAULT VALUES; RETURN NULL; END';
	CREATE TRIGGER record_mailbox_claim BEFORE UPDATE ON plugin_email.mailbox_connections
		FOR EACH STATEMENT EXECUTE FUNCTION public.record_mailbox_claim()`

// claimedSince reports whether a server looked for a mailbox to read at a time or later.
const claimedSince = "SELECT EXISTS (SELECT FROM public.mailbox_claims WHERE claimed_at >= $1)"

// nextReadLine finds the time of the next read in what email:status prints.
var nextReadLine = regexp.MustCompile(`(?m)^next read +(\S+)$`)

// bindServing binds the steps that start and stop AlphOne and wait for its rounds.
func (s *syncScenario) bindServing(sc *godog.ScenarioContext) {
	sc.When(`^AlphOne serves$`, s.serveAlphOne)
	sc.Step(`^AlphOne serves and finish(?:ed|es) its first round$`, s.serveFirstRound)
	sc.When(`^AlphOne serves for (\d+) poll intervals$`, s.serveForIntervals)
	sc.When(`^AlphOne finishes another round$`, s.awaitNextRound)
	sc.When(`^AlphOne stops$`, s.stopServer)
	sc.When(`^two AlphOne servers serve over one database$`, s.serveTwice)
	sc.After(func(ctx context.Context, _ *godog.Scenario, _ error) (context.Context, error) {
		return ctx, s.secondServer.stopServer()
	})
}

// bindOutcomes binds the steps that wait for what AlphOne does by itself.
func (s *syncScenario) bindOutcomes(sc *godog.ScenarioContext) {
	sc.Then(`^the workspace "([^"]*)" soon holds (\d+) mails?$`, s.awaitMails)
	sc.Then(`^the contact "([^"]*)" in "([^"]*)" soon holds the mail "([^"]*)"$`, s.awaitContactMail)
	sc.Then(`^the event "([^"]*)" soon carries the mail "([^"]*)"$`, s.awaitEvent)
	sc.Then(`^the mailbox of "([^"]*)" is soon "([^"]*)"$`, s.awaitState)
	sc.Then(`^the status of "([^"]*)" says "([^"]*)"$`, s.statusCarries)
	sc.Then(`^the next read of "([^"]*)" is at least (\d+) minutes away$`, s.wantNextReadAfter)
}

// bindMailboxMails binds the steps that put mail into the mailboxes of Microsoft 365.
func (s *syncScenario) bindMailboxMails(sc *godog.ScenarioContext) {
	sc.Given(`^"([^"]*)" wrote "([^"]*)" to "([^"]*)" (\d+) days? ago$`, s.deliverDaysAgo)
	sc.When(`^"([^"]*)" writes "([^"]*)" to "([^"]*)"$`, s.deliver)
	sc.Given(`^Microsoft 365 holds (\d+) mails from "([^"]*)" to "([^"]*)"$`, s.deliverMany)
	sc.When(`^the shared mailbox "([^"]*)" sends "([^"]*)" to "([^"]*)"$`, s.send)
	sc.Given(`^the shared mailbox "([^"]*)" holds the draft "([^"]*)" to "([^"]*)"$`, s.addDraft)
	sc.When(`^somebody moves "([^"]*)" out of the inbox and back$`, s.moveOutAndBack)
	sc.Then(`^Microsoft 365 was asked for (\d+) raw mails?$`, s.wantDownloads)
}

// bindMicrosoftFaults binds the steps that make Microsoft 365 answer worse, or well again.
func (s *syncScenario) bindMicrosoftFaults(sc *godog.ScenarioContext) {
	sc.Given(`^Microsoft 365 fails the next (\d+) downloads of "([^"]*)"$`, s.failDownloads)
	sc.Given(`^Microsoft 365 never ends a download of "([^"]*)"$`, s.hangDownloads)
	sc.Step(`^Microsoft 365 does not let the app read "([^"]*)"$`, s.microsoft.Deny)
	sc.When(`^Microsoft 365 lets the app read "([^"]*)"$`, s.microsoft.Allow)
	sc.When(`^Microsoft 365 asks for a pause of (\d+) hours?$`, s.throttle)
	sc.When(`^Microsoft 365 forgets every place in its listings$`, s.microsoft.ExpireLinks)
	sc.When(`^the client secret of "[^"]*" ends$`, s.microsoft.EndSecret)
}

// waitUntil runs check until it passes, returning its last failure when the time is over.
func waitUntil(check func() error) error {
	deadline := time.Now().Add(soonTimeout)
	for {
		err := check()
		if err == nil || time.Now().After(deadline) {
			return err
		}
		time.Sleep(probePause)
	}
}

// readDatabaseTime returns the time of the database.
func (s *syncScenario) readDatabaseTime(ctx context.Context) (time.Time, error) {
	var now time.Time
	err := s.pool.QueryRow(ctx, databaseTime).Scan(&now)
	return now, err
}

// awaitTrue waits until query, which reads one boolean, answers true for since, an error that says failure otherwise.
func (s *syncScenario) awaitTrue(ctx context.Context, failure, query string, since time.Time) error {
	return waitUntil(func() error {
		var isTrue bool
		if err := s.pool.QueryRow(ctx, query, since).Scan(&isTrue); err != nil || !isTrue {
			return fmt.Errorf("%s within %v (%v)", failure, soonTimeout, err)
		}
		return nil
	})
}

// awaitRound waits until every connected mailbox finished a round that began at since or later.
func (s *syncScenario) awaitRound(ctx context.Context, since time.Time) error {
	return s.awaitTrue(ctx, "AlphOne finished no round", finishedRounds, since)
}

// serveFirstRound starts AlphOne and waits until every connected mailbox finished its first round.
func (s *syncScenario) serveFirstRound(ctx context.Context) error {
	if err := s.serveAlphOne(); err != nil {
		return err
	}
	return s.awaitRound(ctx, time.Time{})
}

// awaitNextRound waits until every connected mailbox finished a round that began after this step.
func (s *syncScenario) awaitNextRound(ctx context.Context) error {
	now, err := s.readDatabaseTime(ctx)
	if err != nil {
		return err
	}
	return s.awaitRound(ctx, now)
}

// serveForIntervals waits until AlphOne, started when it does not serve, still looks for mail count intervals later.
func (s *syncScenario) serveForIntervals(ctx context.Context, count int) error {
	if s.stopServing == nil {
		if err := s.serveAlphOne(); err != nil {
			return err
		}
	}
	if err := s.execEach(ctx, recordClaims); err != nil {
		return err
	}
	now, err := s.readDatabaseTime(ctx)
	if err != nil {
		return err
	}
	return s.awaitTrue(ctx, "AlphOne looked for no mail", claimedSince,
		now.Add(time.Duration(count)*syncPollInterval))
}

// serveTwice starts two servers over one database, neither of them reading a mailbox before both serve.
func (s *syncScenario) serveTwice(ctx context.Context) error {
	maps.Copy(s.secondServer.env, s.env)
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, lockConnections); err != nil {
			return err
		}
		return errors.Join(s.serveAlphOne(), s.secondServer.serveAlphOne())
	})
}

// awaitMails waits until the workspace called name stores want mails and no server reads its mailbox.
func (s *syncScenario) awaitMails(ctx context.Context, name string, want int) error {
	return waitUntil(func() error {
		var stored int
		var isLeased bool
		if err := s.pool.QueryRow(ctx, mailsAndLease, s.workspaces[name]).Scan(&stored, &isLeased); err != nil {
			return err
		}
		if stored != want || isLeased {
			return fmt.Errorf("the workspace %s holds %d mails, its mailbox leased %v, want %d mails and no lease",
				name, stored, isLeased, want)
		}
		return nil
	})
}

// awaitContactMail waits until the contact called name in the workspace is linked to the mail titled subject.
func (s *syncScenario) awaitContactMail(ctx context.Context, name, workspace, subject string) error {
	return waitUntil(func() error { return s.contactHolds(ctx, name, workspace, subject) })
}

// awaitEvent waits until the one event called name carries the mail titled subject.
func (s *syncScenario) awaitEvent(ctx context.Context, name, subject string) error {
	return waitUntil(func() error { return s.eventCarriesTheMail(ctx, name, subject) })
}

// awaitState waits until email:status names state for the mailbox of the workspace.
func (s *syncScenario) awaitState(workspace, state string) error {
	return waitUntil(func() error { return s.wantState(workspace, state) })
}

// statusCarries fails unless email:status prints text about the workspace.
func (s *syncScenario) statusCarries(workspace, text string) error {
	status, err := s.status(workspace)
	if err == nil && !strings.Contains(status, text) {
		err = fmt.Errorf("email:status of %s answers %q, want it to say %q", workspace, status, text)
	}
	return err
}

// wantNextReadAfter fails unless email:status says the next read of the workspace is minutes away or more.
func (s *syncScenario) wantNextReadAfter(workspace string, minutes int) error {
	status, err := s.status(workspace)
	if err != nil {
		return err
	}
	line := nextReadLine.FindStringSubmatch(status)
	if line == nil {
		return fmt.Errorf("email:status of %s answers %q, want the time of its next read", workspace, status)
	}
	nextRead, err := time.Parse(time.RFC3339, line[1])
	if err != nil {
		return fmt.Errorf("reading the next read of %s: %w", workspace, err)
	}
	if time.Until(nextRead) < time.Duration(minutes)*time.Minute {
		return fmt.Errorf("the next read of %s is at %v, want it %d minutes away or more", workspace, nextRead, minutes)
	}
	return nil
}

// disconnect disconnects the mailbox of the workspace, confirmed with -yes, and fails unless the command exits 0.
func (s *syncScenario) disconnect(workspace string) error {
	s.result = s.answer("", "email:disconnect", s.workspaces[workspace].String(), "-as", s.operator, "-yes")
	return s.wantExitZero()
}

// mailBetween returns a mail titled subject from one address to another.
func mailBetween(from, to, subject string) microsofttest.Mail {
	return microsofttest.Mail{From: from, To: []string{to}, Subject: subject, Text: "This is the text of " + subject}
}

// deliver puts a mail titled subject into the inbox at address now.
func (s *syncScenario) deliver(from, subject, address string) {
	s.deliverDaysAgo(from, subject, address, 0)
}

// deliverDaysAgo puts a mail titled subject into the inbox at address, received the given number of days ago.
func (s *syncScenario) deliverDaysAgo(from, subject, address string, days int) {
	mail := mailBetween(from, address, subject)
	mail.ReceivedAt = time.Now().AddDate(0, 0, -days)
	s.mailIDs[subject] = s.microsoft.Deliver(address, mail)
}

// deliverMany puts count mails into the inbox at address, received a day ago.
func (s *syncScenario) deliverMany(count int, from, address string) {
	for i := range count {
		s.deliverDaysAgo(from, "Mail "+strconv.Itoa(i+1), address, 1)
	}
}

// send puts a mail titled subject into the sent mail of the mailbox at address.
func (s *syncScenario) send(address, subject, to string) {
	s.mailIDs[subject] = s.microsoft.Send(address, mailBetween(address, to, subject))
}

// addDraft puts a draft titled subject into the mailbox at address.
func (s *syncScenario) addDraft(address, subject, to string) {
	s.mailIDs[subject] = s.microsoft.AddDraft(address, mailBetween(address, to, subject))
}

// moveOutAndBack moves the mail titled subject out of its folder and back.
func (s *syncScenario) moveOutAndBack(subject string) {
	s.microsoft.MoveOutAndBack(s.mailIDs[subject])
}

// failDownloads fails the next count downloads of the mail titled subject.
func (s *syncScenario) failDownloads(count int, subject string) {
	s.microsoft.FailDownloads(s.mailIDs[subject], count)
}

// hangDownloads never ends a download of the mail titled subject.
func (s *syncScenario) hangDownloads(subject string) {
	s.microsoft.HangDownloads(s.mailIDs[subject])
}

// throttle asks for a pause of the given number of hours on every call about the mailbox.
func (s *syncScenario) throttle(hours int) {
	s.microsoft.Throttle(mailboxAddress, time.Duration(hours)*time.Hour)
}

// wantDownloads fails unless Microsoft 365 was asked for want raw mails.
func (s *syncScenario) wantDownloads(want int) error {
	if downloads := s.microsoft.Downloads(); downloads != want {
		return fmt.Errorf("Microsoft 365 was asked for %d raw mails, want %d", downloads, want)
	}
	return nil
}
