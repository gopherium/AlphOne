// SPDX-License-Identifier: Elastic-2.0

package email

import (
	"bufio"
	"cmp"
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"math"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/gopherium/alphone/plugins/email/message"
	"github.com/gopherium/alphone/plugins/email/microsoft"
	"github.com/gopherium/alphone/plugins/email/provider"
	"github.com/gopherium/alphone/sdk"
)

const (
	// tenantIDFlag names the organisation at Microsoft.
	tenantIDFlag = "tenant-id"
	// clientIDFlag names the app at Microsoft.
	clientIDFlag = "client-id"
)

const (
	// tenantIDLabel is what Microsoft calls the id of an organisation.
	tenantIDLabel = "Directory (tenant) ID"
	// clientIDLabel is what Microsoft calls the id of an app.
	clientIDLabel = "Application (client) ID"
)

// invalidClientCode is the error code Microsoft answers to a client secret it does not take.
const invalidClientCode = "invalid_client"

// errPreview rolls back a transaction that only shows what a line would do.
var errPreview = errors.New("email: a preview changes nothing")

// connectRequest is what a line of email:connect-microsoft asks for.
type connectRequest struct {
	// tenant names the workspace.
	tenant uuid.UUID
	// address is the address of the mailbox, lowercased.
	address string
	// aliases are the other addresses that reach the mailbox, nil on a line that leaves them out.
	aliases []string
	// config names the organisation and the app at Microsoft.
	config microsoftConfig
	// clientSecret is the client secret of the app.
	clientSecret string
}

// connectAnswer is everything email:connect-microsoft says about a line that connects a mailbox.
type connectAnswer struct {
	// apply reports a line that holds -yes.
	apply bool
	// change is what the line changed, or would change.
	change connectionChange
	// lastError is the fixed word for what the check at Microsoft found, empty when the mailbox can be read.
	lastError string
	// hasContactEmail reports a workspace that knows at least one contact by an email address.
	hasContactEmail bool
	// importStart is when the oldest mail an import reads was received.
	importStart time.Time
	// backoffMax is the longest wait between two tries of a mailbox that cannot be read.
	backoffMax time.Duration
}

// newMicrosoftClient returns the client that reads every connected mailbox of Microsoft 365.
func newMicrosoftClient(deps sdk.Deps, cfg settings) (*microsoft.Client, error) {
	return microsoft.NewClient(microsoft.Config{
		GraphURL: cfg.provider.microsoftGraphURL, LoginURL: cfg.provider.microsoftLoginURL,
		RequestTimeout: cfg.provider.timeout, DownloadTimeout: cfg.provider.downloadTimeout,
		PageSize: cfg.poll.batch, TokenCacheSize: tokenCacheSize(deps.TenantsHeld),
	})
}

// tokenCacheSize returns how many tokens to keep for tenantsHeld workspaces, the default for zero or below.
func tokenCacheSize(tenantsHeld int) int {
	return cmp.Or(max(tenantsHeld, 0), sdk.DefaultTenantsHeld)
}

// connectCommand returns email:connect-microsoft, which connects a shared mailbox of Microsoft 365 to a workspace.
func (p *Plugin) connectCommand() sdk.Command {
	return sdk.Command{
		Name:       connectCommandName,
		Summary:    "connect a shared mailbox of Microsoft 365 to a workspace, the client secret on standard input",
		Args:       []string{"workspace"},
		Flags:      declareConnectFlags,
		Needs:      []string{mailboxFlag, tenantIDFlag, clientIDFlag},
		Writes:     true,
		Capability: manageMailbox,
		Run:        p.connectMicrosoft,
	}
}

// declareConnectFlags declares the flags of email:connect-microsoft on fs.
func declareConnectFlags(fs *flag.FlagSet) {
	fs.String(mailboxFlag, "", "`email` address of the shared mailbox")
	fs.String(aliasFlag, "", "comma separated `emails` that also reach the mailbox, the stored ones stay when left out")
	fs.String(tenantIDFlag, "", "the "+tenantIDLabel+" of the app at Microsoft, a `uuid`")
	fs.String(clientIDFlag, "", "the "+clientIDLabel+" of the app at Microsoft, a `uuid`")
}

// disconnectCommand returns email:disconnect, which stops reading the mailbox of a workspace.
func (p *Plugin) disconnectCommand() sdk.Command {
	return sdk.Command{
		Name:       disconnectCommandName,
		Summary:    "stop reading the mailbox of a workspace and forget its client secret, the stored mail stays",
		Args:       []string{"workspace"},
		Writes:     true,
		Capability: manageMailbox,
		Run:        p.disconnectMailbox,
	}
}

// connectMicrosoft connects the mailbox the call names once Microsoft lets it be read, a preview until -yes.
func (p *Plugin) connectMicrosoft(ctx context.Context, call sdk.Call) error {
	request, err := readConnectRequest(call)
	if err != nil {
		return err
	}
	encryptedSecret, err := p.encryptRequestSecret(ctx, request)
	if err != nil {
		return err
	}
	if err := p.checkWorkspaceIsOpen(ctx, request.tenant); err != nil {
		return err
	}
	lastError, err := p.checkMailbox(ctx, request)
	if err != nil {
		return err
	}
	hasContactEmail, err := p.hasContactEmail(ctx, request.tenant)
	if err != nil {
		return err
	}
	change, err := p.storeConnection(ctx, call.Apply, request.tenant, connectionValues{
		address: request.address, aliases: request.aliases, config: request.config, encryptedSecret: encryptedSecret,
		lastError: lastError,
	})
	if err != nil {
		return err
	}
	answer := connectAnswer{
		apply: call.Apply, change: change, lastError: lastError, hasContactEmail: hasContactEmail,
		importStart: p.now().Add(-p.syncWindow).UTC(), backoffMax: p.backoffMax,
	}
	_, _ = io.WriteString(call.Stdout, answer.text())
	_, _ = io.WriteString(call.Stderr, answer.warnings())
	return nil
}

// readConnectRequest returns what the flags and the input of call ask for, an error naming the first wrong value.
func readConnectRequest(call sdk.Call) (connectRequest, error) {
	tenant, err := parseWorkspace(connectCommandName, call.Args[0])
	if err != nil {
		return connectRequest{}, err
	}
	address, err := parseMailboxAddress(mailboxFlag, call.Flags[mailboxFlag])
	if err != nil {
		return connectRequest{}, err
	}
	aliases, err := parseAliases(call.Flags)
	if err != nil {
		return connectRequest{}, err
	}
	config, err := parseMicrosoftConfig(tenant, call.Flags)
	if err != nil {
		return connectRequest{}, err
	}
	clientSecret, err := readClientSecret(call)
	if err != nil {
		return connectRequest{}, err
	}
	return connectRequest{
		tenant: tenant, address: address, aliases: aliases, config: config, clientSecret: clientSecret,
	}, nil
}

// parseMailboxAddress returns the one email address text holds, lowercased, an error naming flagName for another text.
func parseMailboxAddress(flagName, text string) (string, error) {
	addresses := message.ParseAddresses(text)
	if len(addresses) == 0 || !strings.EqualFold(addresses[0].Email, strings.TrimSpace(text)) {
		return "", sdk.Misuse(fmt.Errorf("%s: -%s %q is no email address", connectCommandName, flagName, text))
	}
	return addresses[0].Email, nil
}

// parseAliases returns the aliases of the line, nil when it leaves them out and an empty list when it names none.
func parseAliases(flags map[string]string) ([]string, error) {
	list, isSet := flags[aliasFlag]
	if !isSet {
		return nil, nil
	}
	aliases := []string{}
	for _, text := range aliasesOf(list) {
		alias, err := parseMailboxAddress(aliasFlag, text)
		if err != nil {
			return nil, err
		}
		aliases = append(aliases, alias)
	}
	return aliases, nil
}

// parseMicrosoftConfig returns the two ids of the line, an error for one that is no id at Microsoft.
func parseMicrosoftConfig(tenant uuid.UUID, flags map[string]string) (microsoftConfig, error) {
	tenantID, err := parseMicrosoftID(tenantIDFlag, tenantIDLabel, flags)
	if err != nil {
		return microsoftConfig{}, err
	}
	if tenantID == tenant {
		return microsoftConfig{}, sdk.Misuse(fmt.Errorf(
			"%s: -%s is the id of the workspace, copy the %s of the app at Microsoft instead",
			connectCommandName, tenantIDFlag, tenantIDLabel))
	}
	clientID, err := parseMicrosoftID(clientIDFlag, clientIDLabel, flags)
	if err != nil {
		return microsoftConfig{}, err
	}
	return microsoftConfig{TenantID: tenantID, ClientID: clientID}, nil
}

// parseMicrosoftID returns the id the flag flagName holds, an error that says which id at Microsoft to copy.
func parseMicrosoftID(flagName, label string, flags map[string]string) (uuid.UUID, error) {
	id, err := uuid.Parse(flags[flagName])
	if err != nil {
		return uuid.Nil, sdk.Misuse(fmt.Errorf("%s: -%s %q is no UUID, copy the %s of the app at Microsoft",
			connectCommandName, flagName, flags[flagName], label))
	}
	return id, nil
}

// readClientSecret asks for the client secret and returns the first line of the input.
func readClientSecret(call sdk.Call) (string, error) {
	_, _ = io.WriteString(call.Stdout, "Client secret: ")
	input := bufio.NewScanner(call.Stdin)
	input.Scan()
	if err := input.Err(); err != nil {
		return "", fmt.Errorf("%s: read the client secret: %w", connectCommandName, err)
	}
	clientSecret := strings.TrimSpace(input.Text())
	if clientSecret == "" {
		return "", sdk.Misuse(fmt.Errorf("%s: no client secret on the input", connectCommandName))
	}
	return clientSecret, nil
}

// encryptRequestSecret returns the client secret of request encrypted, an error that says what to do with no key.
func (p *Plugin) encryptRequestSecret(ctx context.Context, request connectRequest) ([]byte, error) {
	encryptedSecret, err := encryptClientSecret(ctx, p.encrypter, request.tenant, request.clientSecret)
	if errors.Is(err, sdk.ErrNoEncryptionKey) {
		return nil, fmt.Errorf("%s: AlphOne has no key to encrypt the client secret with. "+
			"Set ALPHONE_ENCRYPTION_KEY, restart AlphOne, then run this command again", connectCommandName)
	}
	return encryptedSecret, err
}

// checkWorkspaceIsOpen returns an error for a workspace that takes no mail or does not exist.
func (p *Plugin) checkWorkspaceIsOpen(ctx context.Context, tenant uuid.UUID) error {
	takesMail, err := p.ingester.askCommandGate(ctx, connectCommandName, tenant)
	if err == nil && !takesMail {
		return fmt.Errorf("%s: the workspace is closed and takes no mail", connectCommandName)
	}
	return err
}

// checkMailbox reads the mailbox of request once and returns the fixed word to save, an error when nothing is saved.
func (p *Plugin) checkMailbox(ctx context.Context, request connectRequest) (string, error) {
	err := p.microsoft.Mailbox(request.address, microsoft.Credentials{
		TenantID: request.config.TenantID.String(), ClientID: request.config.ClientID.String(),
		ClientSecret: request.clientSecret,
	}).CheckAccess(ctx)
	if errors.Is(err, provider.ErrAccessDenied) {
		return lastErrorAccessDenied, nil
	}
	if err != nil {
		return "", mailboxCheckError(request, err)
	}
	return "", nil
}

// mailboxCheckError returns what a person has to do about err, which the check of the mailbox of request ended with.
func mailboxCheckError(request connectRequest, err error) error {
	answer, _ := errors.AsType[microsoft.Error](err)
	code := cmp.Or(answer.Number, answer.Code)
	switch {
	case answer.Code == invalidClientCode:
		return fmt.Errorf("%s: Microsoft rejects the client secret (%s). Copy the Value of the secret, "+
			"not its Secret ID. Make a new one when it has expired", connectCommandName, code)
	case errors.Is(err, provider.ErrInvalidCredentials):
		return fmt.Errorf("%s: Microsoft rejects the app (%s). Compare -%s %s with the %s and -%s %s with the %s "+
			"of the app at Microsoft", connectCommandName, code, tenantIDFlag, request.config.TenantID, tenantIDLabel,
			clientIDFlag, request.config.ClientID, clientIDLabel)
	case errors.Is(err, provider.ErrMailboxNotFound):
		return fmt.Errorf("%s: Microsoft knows no mailbox %s", connectCommandName, request.address)
	}
	return fmt.Errorf("%s: Microsoft does not answer now, try again: %w", connectCommandName, err)
}

// hasContactEmail reports whether a contact of the workspace tenant has an email address.
func (p *Plugin) hasContactEmail(ctx context.Context, tenant uuid.UUID) (bool, error) {
	var hasEmail bool
	if err := p.pool.QueryRow(ctx,
		"SELECT EXISTS (SELECT FROM core.contact_identities WHERE tenant_id = $1 AND channel = $2)",
		tenant, emailChannel).Scan(&hasEmail); err != nil {
		return false, fmt.Errorf("email: read whether a contact has an email address: %w", err)
	}
	return hasEmail, nil
}

// storeConnection returns what saving values changes in the workspace tenant, and keeps the change when apply is set.
func (p *Plugin) storeConnection(
	ctx context.Context, apply bool, tenant uuid.UUID, values connectionValues,
) (connectionChange, error) {
	var change connectionChange
	err := p.changeConnection(ctx, apply, func(tx pgx.Tx) error {
		var err error
		change, err = saveConnection(ctx, tx, tenant, values, p.syncWindow)
		return err
	})
	if errors.Is(err, errMailboxTaken) {
		err = fmt.Errorf("%s: another workspace already holds %s", connectCommandName, values.address)
	}
	return change, err
}

// changeConnection runs change in one transaction, rolled back unless apply is set.
func (p *Plugin) changeConnection(ctx context.Context, apply bool, change func(tx pgx.Tx) error) error {
	err := pgx.BeginFunc(ctx, p.pool, func(tx pgx.Tx) error {
		if err := change(tx); err != nil || apply {
			return err
		}
		return errPreview
	})
	if errors.Is(err, errPreview) {
		return nil
	}
	return err
}

// disconnectMailbox deletes the connection of the workspace the call names, a preview until -yes.
func (p *Plugin) disconnectMailbox(ctx context.Context, call sdk.Call) error {
	tenant, err := parseWorkspace(disconnectCommandName, call.Args[0])
	if err != nil {
		return err
	}
	var address string
	var deletedFailures int
	err = p.changeConnection(ctx, call.Apply, func(tx pgx.Tx) error {
		conn, isConnected, err := readConnection(ctx, tx, tenant)
		if err != nil {
			return err
		}
		if !isConnected {
			return fmt.Errorf("%s: the workspace has no connected mailbox", disconnectCommandName)
		}
		address = conn.address
		deletedFailures, err = deleteConnection(ctx, tx, tenant)
		return err
	})
	if err != nil {
		return err
	}
	_, _ = fmt.Fprintf(call.Stdout, "%s %s, the mail stored so far stays\n%s",
		previewOrAppliedText(call.Apply, "would disconnect", "disconnected"), address,
		deletedFailuresText(call.Apply, address, deletedFailures))
	return nil
}

// previewOrAppliedText returns preview for a line that changes nothing and applied for one that applies.
func previewOrAppliedText(apply bool, preview, applied string) string {
	if apply {
		return applied
	}
	return preview
}

// deletedFailuresText returns the line about count failed mails deleted with the mailbox at address, none for zero.
func deletedFailuresText(apply bool, address string, count int) string {
	if count == 0 {
		return ""
	}
	return fmt.Sprintf("%s the record of %s of %s that could not be stored\n",
		previewOrAppliedText(apply, "would delete", "deleted"), mailCountText(count), address)
}

// text returns what the line did, or would do.
func (a connectAnswer) text() string {
	text := previewOrAppliedText(a.apply, "would connect ", "connected ") + a.change.box.address
	if a.lastError == "" {
		text += ", its inbox and its sent mail can be read"
	}
	return text + "\naliases: " + aliasesText(a.change.box.aliases) + "\n" + a.importText() +
		deletedFailuresText(a.apply, cmp.Or(a.change.replacedAddress, a.change.box.address), a.change.deletedFailures)
}

// importText returns the line about the mail AlphOne reads next.
func (a connectAnswer) importText() string {
	if !a.change.startsImport {
		return previewOrAppliedText(a.apply,
			"would go on where the last read stopped, and would try the mail that failed again\n",
			"AlphOne goes on where the last read stopped, and tries the mail that failed again\n")
	}
	since := a.importStart.Format(time.DateOnly)
	return previewOrAppliedText(a.apply,
		"would import the mail of known contacts received since "+since+"\n",
		"AlphOne imports the mail of known contacts received since "+since+", "+statusCommandName+" says how far it is\n")
}

// warnings returns one line for each thing a person should know before mail comes in.
func (a connectAnswer) warnings() string {
	address, replacedAddress, warnings := a.change.box.address, a.change.replacedAddress, ""
	if a.lastError != "" {
		warnings += fmt.Sprintf("warning: Microsoft does not let the app read %s. New rights can take up to 2 hours, "+
			"the scope may leave this mailbox out, or the address is misspelt. AlphOne tries again, "+
			"at most %.0f minutes apart. Run this command again to check at once\n",
			address, math.Ceil(a.backoffMax.Minutes()))
	}
	if replacedAddress != "" {
		warnings += fmt.Sprintf("warning: %s replaces %s, the mail stored so far stays", address, replacedAddress)
		if !slices.Contains(a.change.box.aliases, strings.ToLower(replacedAddress)) {
			warnings += fmt.Sprintf(". Add -%s %s when mail still comes in at the old address", aliasFlag, replacedAddress)
		}
		warnings += "\n"
	}
	if !a.hasContactEmail {
		warnings += "warning: no contact has an email address yet, so nothing " + previewOrAppliedText(a.apply,
			"would be imported. Add them first\n",
			"is imported. Add them, run "+disconnectCommandName+", then run this command again\n")
	}
	return warnings
}
