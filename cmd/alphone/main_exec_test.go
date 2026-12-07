// SPDX-License-Identifier: Elastic-2.0

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"slices"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/gopherium/framework/gonsole/testkit"

	"github.com/gopherium/alphone/internal/role"
	"github.com/gopherium/alphone/internal/version"
)

func TestMainBinaryRequiresDatabaseURL(t *testing.T) {
	t.Parallel()

	binary, env := testkit.CoverBinary(t, "ALPHONE_", "alphone")
	var stderr bytes.Buffer
	cmd := exec.Command(binary, "serve")
	cmd.Dir = t.TempDir()
	cmd.Env = env
	cmd.Stderr = &stderr

	err := cmd.Run()

	var exitErr *exec.ExitError
	if !errors.As(err, &exitErr) || exitErr.ExitCode() != 1 {
		t.Fatalf("alphone serve without configuration: %v, want exit code 1", err)
	}
	if !strings.Contains(stderr.String(), "ALPHONE_DATABASE_URL is required") {
		t.Errorf("stderr = %q, want it to report the missing database URL", stderr.String())
	}
}

// listingBudget bounds a bare run, which must print the listing and end rather than serve.
const listingBudget = 30 * time.Second

func TestMainBinaryListsTheCommandsWhenNoneIsNamed(t *testing.T) {
	t.Parallel()

	binary, env := testkit.CoverBinary(t, "ALPHONE_", "alphone")
	databaseURL := barePostgres(t)
	ctx, cancel := context.WithTimeout(t.Context(), listingBudget)
	defer cancel()
	var stdout, stderr bytes.Buffer
	cmd := exec.CommandContext(ctx, binary)
	cmd.Dir = t.TempDir()
	cmd.Env = append(env, "ALPHONE_DATABASE_URL="+databaseURL)
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr

	err := cmd.Run()

	inProcess := testkit.Getenv(map[string]string{"ALPHONE_DATABASE_URL": databaseURL})
	want := testkit.Run(t, programOver(role.NewRegistry(), inProcess, registerPlugins), "")
	if err != nil || stdout.String() != want.Stdout || stderr.String() != want.Stderr {
		t.Errorf("alphone = %v, stdout %q, stderr %q, want 0 and the listing the program prints in process %q",
			err, stdout.String(), stderr.String(), want.Stdout)
	}
	if schemas := extraSchemas(t, databaseURL); len(schemas) > 0 {
		t.Errorf("the database holds the schemas %v after a bare run, want nothing served or migrated", schemas)
	}
}

func TestMainBinaryPrintsWhatTheProgramPrintsInProcess(t *testing.T) {
	t.Parallel()

	tests := map[string]struct {
		args     []string
		settings map[string]string
		code     int
	}{
		"the seed help":   {[]string{"seed", "-h"}, nil, 0},
		"an unknown flag": {[]string{"seed", "-now"}, nil, 2},
		"a seed preview while a mail relay is set": {
			[]string{"seed"}, map[string]string{"ALPHONE_SMTP_HOST": "smtp.example.com"}, 1,
		},
	}
	for testName, tc := range tests {
		t.Run(testName, func(t *testing.T) {
			t.Parallel()

			binary, env := testkit.CoverBinary(t, "ALPHONE_", "alphone")
			var stdout, stderr bytes.Buffer
			cmd := exec.Command(binary, tc.args...)
			cmd.Dir = t.TempDir()
			cmd.Env = env
			for key, value := range tc.settings {
				cmd.Env = append(cmd.Env, key+"="+value)
			}
			cmd.Stdout = &stdout
			cmd.Stderr = &stderr

			err := cmd.Run()

			var exitErr *exec.ExitError
			if err != nil && !errors.As(err, &exitErr) {
				t.Fatalf("alphone %q: %v", tc.args, err)
			}
			want := testkit.Run(t, bareProgram(tc.settings), "", tc.args...)
			if code := cmd.ProcessState.ExitCode(); code != tc.code || want.Code != tc.code ||
				stdout.String() != want.Stdout || stderr.String() != want.Stderr {
				t.Errorf("alphone %q = %d, stdout %q, stderr %q, want %d and the in process %q and %q", tc.args,
					code, stdout.String(), stderr.String(), tc.code, want.Stdout, want.Stderr)
			}
		})
	}
}

func TestMainBinaryPrintsHelp(t *testing.T) {
	t.Parallel()

	binary, env := testkit.CoverBinary(t, "ALPHONE_", "alphone")
	var stdout bytes.Buffer
	cmd := exec.Command(binary, "--help")
	cmd.Dir = t.TempDir()
	cmd.Env = env
	cmd.Stdout = &stdout

	if err := cmd.Run(); err != nil {
		t.Fatalf("alphone --help: %v, want it to succeed", err)
	}
	if !strings.Contains(stdout.String(), "\n  serve ") {
		t.Errorf("stdout = %q, want the base commands listed", stdout.String())
	}
}

func TestMainBinaryRefusesAnUnknownArgument(t *testing.T) {
	t.Parallel()

	binary, env := testkit.CoverBinary(t, "ALPHONE_", "alphone")
	var stderr bytes.Buffer
	cmd := exec.Command(binary, "not-a-command")
	cmd.Dir = t.TempDir()
	cmd.Env = env
	cmd.Stderr = &stderr

	err := cmd.Run()

	var exitErr *exec.ExitError
	if !errors.As(err, &exitErr) || exitErr.ExitCode() != 2 {
		t.Fatalf("alphone with an unknown argument: %v, want exit code 2", err)
	}
	if !strings.Contains(stderr.String(), `unknown command "not-a-command"`) {
		t.Errorf("stderr = %q, want the argument refused", stderr.String())
	}
	if strings.Contains(stderr.String(), "ALPHONE_DATABASE_URL is required") {
		t.Errorf("stderr = %q, want the server never started", stderr.String())
	}
}

func TestMainBinaryRefusesTheCommandNamesFromBeforeTheCommandLine(t *testing.T) {
	t.Parallel()

	for _, name := range []string{"createadmin", "grantrole"} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			binary, env := testkit.CoverBinary(t, "ALPHONE_", "alphone")
			var stderr bytes.Buffer
			cmd := exec.Command(binary, name, "-role", "admin")
			cmd.Dir = t.TempDir()
			cmd.Env = env
			cmd.Stderr = &stderr

			err := cmd.Run()

			var exitErr *exec.ExitError
			if !errors.As(err, &exitErr) || exitErr.ExitCode() != 2 {
				t.Fatalf("alphone %s: %v with stderr %q, want exit code 2", name, err, stderr.String())
			}
			if !strings.Contains(stderr.String(), `unknown command "`+name+`"`) {
				t.Errorf("stderr = %q, want the old command name refused", stderr.String())
			}
		})
	}
}

func TestMainBinaryCreateAdminReportsFailure(t *testing.T) {
	t.Parallel()

	binary, env := testkit.CoverBinary(t, "ALPHONE_", "alphone")
	var stderr bytes.Buffer
	cmd := exec.Command(binary,
		"account:create-admin", "-email", "admin@example.com", "-name", "Admin", "-role", "admin")
	cmd.Dir = t.TempDir()
	cmd.Env = env
	cmd.Stderr = &stderr

	err := cmd.Run()

	var exitErr *exec.ExitError
	if !errors.As(err, &exitErr) || exitErr.ExitCode() != 1 {
		t.Fatalf("account:create-admin without configuration: %v, want exit code 1", err)
	}
	if !strings.Contains(stderr.String(), "ALPHONE_DATABASE_URL is required") {
		t.Errorf("stderr = %q, want it to report the missing database URL", stderr.String())
	}
}

func TestMainBinaryCreateAdminWantsItsFlagsBeforeTheDatabase(t *testing.T) {
	t.Parallel()

	binary, env := testkit.CoverBinary(t, "ALPHONE_", "alphone")
	var stderr bytes.Buffer
	cmd := exec.Command(binary, "account:create-admin", "-email", "admin@example.com", "-name", "Admin")
	cmd.Dir = t.TempDir()
	cmd.Env = env
	cmd.Stderr = &stderr

	err := cmd.Run()

	var exitErr *exec.ExitError
	if !errors.As(err, &exitErr) || exitErr.ExitCode() != 2 {
		t.Fatalf("account:create-admin without -role: %v, want exit code 2", err)
	}
	if want := "alphone: account:create-admin wants -role <role>\n"; !strings.HasPrefix(stderr.String(), want) {
		t.Errorf("stderr = %q, want it to open with %q", stderr.String(), want)
	}
}

func TestMainBinaryCreateAdminCreatesUser(t *testing.T) {
	t.Parallel()

	binary, env := testkit.CoverBinary(t, "ALPHONE_", "alphone")
	var stdout, stderr bytes.Buffer
	cmd := exec.Command(binary,
		"account:create-admin", "-email", "admin@example.com", "-name", "Admin", "-role", "admin")
	cmd.Dir = t.TempDir()
	cmd.Env = append(env, "ALPHONE_DATABASE_URL="+testDatabaseURL(t))
	cmd.Stdin = strings.NewReader("correct horse battery\n")
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr

	if err := cmd.Run(); err != nil {
		t.Fatalf("account:create-admin: %v, stderr: %s", err, stderr.String())
	}

	if !strings.Contains(stdout.String(), "created user admin@example.com") {
		t.Errorf("stdout = %q, want it to confirm the created user", stdout.String())
	}
}

func TestMainBinarySeedReportsFailure(t *testing.T) {
	t.Parallel()

	binary, env := testkit.CoverBinary(t, "ALPHONE_", "alphone")
	var stderr bytes.Buffer
	cmd := exec.Command(binary, "seed", "-yes")
	cmd.Dir = t.TempDir()
	cmd.Env = env
	cmd.Stderr = &stderr

	err := cmd.Run()

	var exitErr *exec.ExitError
	if !errors.As(err, &exitErr) || exitErr.ExitCode() != 1 {
		t.Fatalf("seed -yes without configuration: %v, want exit code 1", err)
	}
	if !strings.Contains(stderr.String(), "ALPHONE_DATABASE_URL is required") {
		t.Errorf("stderr = %q, want it to report the missing database URL", stderr.String())
	}
}

func TestMainBinarySeedHelpSeedsNothing(t *testing.T) {
	t.Parallel()

	binary, env := testkit.CoverBinary(t, "ALPHONE_", "alphone")
	databaseURL := testDatabaseURL(t)
	var stdout, stderr bytes.Buffer
	cmd := exec.Command(binary, "seed", "-h")
	cmd.Dir = t.TempDir()
	cmd.Env = append(env, "ALPHONE_DATABASE_URL="+databaseURL)
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr

	if err := cmd.Run(); err != nil {
		t.Fatalf("seed -h: %v, stderr: %s", err, stderr.String())
	}

	if strings.Contains(stdout.String(), "password1234") || !strings.Contains(stdout.String(), "alphone seed") {
		t.Errorf("stdout = %q, want the seed help and no demo credentials", stdout.String())
	}
	pool := testPool(t, databaseURL)
	if contacts, tasks := countRows(t, pool, "core.contacts"), countRows(t, pool, "core.tasks"); contacts+tasks != 0 {
		t.Errorf("rows after seed -h = %d contacts and %d tasks, want none", contacts, tasks)
	}
}

func TestMainBinarySeedStoresDemoData(t *testing.T) {
	t.Parallel()

	binary, env := testkit.CoverBinary(t, "ALPHONE_", "alphone")
	var stdout, stderr bytes.Buffer
	cmd := exec.Command(binary, "seed", "-yes")
	cmd.Dir = t.TempDir()
	cmd.Env = append(env, "ALPHONE_DATABASE_URL="+testDatabaseURL(t))
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr

	if err := cmd.Run(); err != nil {
		t.Fatalf("seed: %v, stderr: %s", err, stderr.String())
	}

	if !strings.Contains(stdout.String(), "admin@example.com / password1234") {
		t.Errorf("stdout = %q, want it to print the demo credentials", stdout.String())
	}
}

func TestMainBinarySeedFillsTheDemoImportField(t *testing.T) {
	t.Parallel()

	binary, env := testkit.CoverBinary(t, "ALPHONE_", "alphone")
	databaseURL := testDatabaseURL(t)
	var stderr bytes.Buffer
	seedCmd := exec.Command(binary, "seed", "-yes")
	seedCmd.Dir = t.TempDir()
	seedCmd.Env = append(env, "ALPHONE_DATABASE_URL="+databaseURL)
	seedCmd.Stderr = &stderr
	if err := seedCmd.Run(); err != nil {
		t.Fatalf("seed: %v, stderr: %s", err, stderr.String())
	}
	addr, secret := servedSeededBinary(t, databaseURL)

	read := postGraph(t, addr, secret,
		`{"query":"{ contacts(q: \"Grace Hopper\", first: 50) { edges { node { name birthDate } } } }"}`)

	if read.Data.Contacts == nil {
		t.Fatal("the read answered no contacts, want the seeded demo import")
	}
	var found bool
	for _, edge := range read.Data.Contacts.Edges {
		if edge.Node["name"] != "Grace Hopper" {
			continue
		}
		found = true
		if edge.Node["birthDate"] != "1906-12-09" {
			t.Errorf("birthDate = %#v, want the value the seed path's providers wrote",
				edge.Node["birthDate"])
		}
	}
	if !found {
		t.Error("the seeded demo import listed no Grace Hopper, want the imported contact")
	}
}

func TestMainBinarySeedFillsTheDemoHistoryOnTheFirstRun(t *testing.T) {
	t.Parallel()

	binary, env := testkit.CoverBinary(t, "ALPHONE_", "alphone")
	databaseURL := testDatabaseURL(t)
	var stderr bytes.Buffer
	seedCmd := exec.Command(binary, "seed", "-yes")
	seedCmd.Dir = t.TempDir()
	seedCmd.Env = append(env, "ALPHONE_DATABASE_URL="+databaseURL)
	seedCmd.Stderr = &stderr
	if err := seedCmd.Run(); err != nil {
		t.Fatalf("seed: %v, stderr: %s", err, stderr.String())
	}
	addr, secret := servedSeededBinary(t, databaseURL)

	read := postGraph(t, addr, secret,
		`{"query":"{ contacts(q: \"Maria Perez\", first: 50) { edges { node { name birthDate history } } } }"}`)

	if read.Data.Contacts == nil {
		t.Fatal("the read answered no contacts, want the seeded demo contact")
	}
	var maria map[string]any
	for _, edge := range read.Data.Contacts.Edges {
		if edge.Node["name"] == "Maria Perez" {
			maria = edge.Node
		}
	}
	if maria == nil {
		t.Fatal("the seed listed no Maria Perez, want the demo contact")
	}
	if maria["birthDate"] != "1990-04-17" {
		t.Errorf("birthDate = %#v, want 1990-04-17", maria["birthDate"])
	}
	if rows, ok := maria["history"].([]any); !ok || len(rows) != 3 {
		t.Errorf("history = %#v, want the three demo entries from a single seed run", maria["history"])
	}
}

func TestMainBinaryStoresAndAnswersTheLocale(t *testing.T) {
	t.Parallel()

	binary, env := testkit.CoverBinary(t, "ALPHONE_", "alphone")
	databaseURL := testDatabaseURL(t)
	var stderr bytes.Buffer
	seedCmd := exec.Command(binary, "seed", "-yes")
	seedCmd.Dir = t.TempDir()
	seedCmd.Env = append(env, "ALPHONE_DATABASE_URL="+databaseURL)
	seedCmd.Stderr = &stderr
	if err := seedCmd.Run(); err != nil {
		t.Fatalf("seed: %v, stderr: %s", err, stderr.String())
	}
	addr, secret := servedSeededBinary(t, databaseURL)

	set := postGraph(t, addr, secret, `{"query":"mutation { setLocale(locale: \"es-ES\") }"}`)
	if len(set.Errors) > 0 || set.Data.SetLocale != "es-ES" {
		t.Fatalf("setLocale = %q with errors %v, want the choice stored through the real wiring",
			set.Data.SetLocale, set.Errors)
	}

	asked := postGraph(t, addr, secret, `{"query":"{ locale }"}`)
	if asked.Data.Locale != "es-ES" {
		t.Errorf("locale = %q, want the stored choice back from the real binary", asked.Data.Locale)
	}
}

// seededDatabaseURL returns a database the binary seeded with the demo data.
func seededDatabaseURL(t *testing.T) string {
	t.Helper()
	binary, env := testkit.CoverBinary(t, "ALPHONE_", "alphone")
	databaseURL := testDatabaseURL(t)
	var stderr bytes.Buffer
	seedCmd := exec.Command(binary, "seed", "-yes")
	seedCmd.Dir = t.TempDir()
	seedCmd.Env = append(env, "ALPHONE_DATABASE_URL="+databaseURL)
	seedCmd.Stderr = &stderr
	if err := seedCmd.Run(); err != nil {
		t.Fatalf("seed: %v, stderr: %s", err, stderr.String())
	}
	return databaseURL
}

func TestMainBinaryServesTheLegalLinksTheEnvironmentNames(t *testing.T) {
	t.Parallel()

	addr, _ := servedSeededBinary(t, seededDatabaseURL(t),
		"ALPHONE_PRIVACY_URL=https://example.com/legal/privacy",
		"ALPHONE_TERMS_URL=https://example.com/legal/terms",
	)

	answered := postGraphAnonymously(t, "http://"+addr, `{"query":"{ legalLinks { privacyUrl termsUrl } }"}`)

	var read graphAnswer
	if err := json.Unmarshal([]byte(answered), &read); err != nil {
		t.Fatalf("decoding %s: %v", answered, err)
	}
	held := read.Data.LegalLinks
	if held.PrivacyURL != "https://example.com/legal/privacy" || held.TermsURL != "https://example.com/legal/terms" {
		t.Errorf("legal links = %+v, want the addresses the environment names", held)
	}
}

func TestMainBinaryServesTheAdminSettingsTheEnvironmentNames(t *testing.T) {
	t.Parallel()

	addr, secret := servedSeededBinary(t, seededDatabaseURL(t),
		"ALPHONE_GRAPH_PAGE_CAP=150",
		"ALPHONE_TOAST_DURATION=9s",
		"ALPHONE_TOAST_ACTION_DURATION=14s",
		"ALPHONE_DIALOG_WRITE_TIMEOUT=45s",
		"ALPHONE_LIST_PAGE_SIZES=5,15",
		"ALPHONE_LIST_PAGE_SIZE=15",
		"ALPHONE_FORMAT_LOCALE=de-DE",
	)

	read := postGraph(t, addr, secret,
		`{"query":"{ adminSettings { toastMilliseconds toastActionMilliseconds dialogWriteTimeoutMilliseconds `+
			`listPageSizes listPageSize contactPageCap formatLocale } }"}`)

	held := read.Data.AdminSettings
	if held.ToastMilliseconds != 9000 || held.ListPageSize != 15 || held.ContactPageCap != 150 {
		t.Errorf("admin settings = %+v, want the toast time, opening page and cap the environment names", held)
	}
	if held.ToastActionMilliseconds != 14000 {
		t.Errorf("toastActionMilliseconds = %d, want the 14000 the environment names", held.ToastActionMilliseconds)
	}
	if held.DialogWriteTimeoutMilliseconds != 45000 {
		t.Errorf("dialogWriteTimeoutMilliseconds = %d, want the 45000 the environment names",
			held.DialogWriteTimeoutMilliseconds)
	}
	if held.FormatLocale != "de-DE" {
		t.Errorf("formatLocale = %q, want the locale the environment names", held.FormatLocale)
	}
	if !slices.Equal(held.ListPageSizes, []int{5, 15}) {
		t.Errorf("listPageSizes = %v, want the sizes the environment names", held.ListPageSizes)
	}
}

func TestMainBinaryServesUntilSignalled(t *testing.T) {
	t.Parallel()

	binary, env := testkit.CoverBinary(t, "ALPHONE_", "alphone")
	addr := testkit.FreeAddr(t)
	var stderr bytes.Buffer
	cmd := exec.Command(binary, "serve")
	cmd.Dir = t.TempDir()
	cmd.Env = append(env,
		"ALPHONE_DATABASE_URL="+testDatabaseURL(t),
		"ALPHONE_ADDR="+addr,
		"ALPHONE_WHATSAPP_VERIFY_TOKEN=e2e-secret",
		"ALPHONE_WHATSAPP_APP_SECRET=e2e-app-secret",
	)
	cmd.Stderr = &stderr
	if err := cmd.Start(); err != nil {
		t.Fatalf("starting alphone: %v", err)
	}
	t.Cleanup(func() { _ = cmd.Process.Kill() })

	waitForServer(t, "http://"+addr)
	if err := cmd.Process.Signal(syscall.SIGTERM); err != nil {
		t.Fatalf("signalling alphone: %v", err)
	}

	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("alphone exited with %v, stderr: %s", err, stderr.String())
		}
	case <-time.After(10 * time.Second):
		t.Fatal("alphone did not shut down after SIGTERM")
	}
	for _, message := range []string{"listening", "shutting down"} {
		if !strings.Contains(stderr.String(), message) {
			t.Errorf("stderr = %q, want it to log %q", stderr.String(), message)
		}
	}
}

// bearerTransport sends every request with the given bearer secret.
type bearerTransport struct {
	secret string
}

// RoundTrip adds the Authorization header and forwards the request.
func (b bearerTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	cloned := r.Clone(r.Context())
	cloned.Header.Set("Authorization", "Bearer "+b.secret)
	return http.DefaultTransport.RoundTrip(cloned)
}

// tokenSecret pulls the a1_ secret out of the token:create output.
func tokenSecret(t *testing.T, stdout string) string {
	t.Helper()
	start := strings.Index(stdout, "a1_")
	if start < 0 {
		t.Fatalf("stdout = %q, want it to carry the secret", stdout)
	}
	secret := stdout[start:]
	if end := strings.IndexAny(secret, " \n"); end >= 0 {
		secret = secret[:end]
	}
	return secret
}

// graphAnswer is the envelope the exec tests read one operation back through.
type graphAnswer struct {
	Data struct {
		DefineField struct {
			ID string `json:"id"`
		} `json:"defineField"`
		CreateContact struct {
			ID string `json:"id"`
		} `json:"createContact"`
		Tenant struct {
			ID   string `json:"id"`
			Name string `json:"name"`
		} `json:"tenant"`
		Me struct {
			Role string `json:"role"`
		} `json:"me"`
		Users []struct {
			ID    string `json:"id"`
			Email string `json:"email"`
		} `json:"users"`
		ImportUpload struct {
			ID string `json:"id"`
		} `json:"importUpload"`
		ImportCommit struct {
			Imported int `json:"imported"`
			Failed   int `json:"failed"`
		} `json:"importCommit"`
		ImportFields []struct {
			Name string `json:"name"`
		} `json:"importFields"`
		Contacts *struct {
			Edges []struct {
				Node map[string]any `json:"node"`
			} `json:"edges"`
		} `json:"contacts"`
		SetLocale     string   `json:"setLocale"`
		Locale        string   `json:"locale"`
		WebhookEvents []string `json:"webhookEvents"`
		ImportJob     struct {
			Rows []struct {
				Position int `json:"position"`
			} `json:"rows"`
		} `json:"importJob"`
		CreateWebhook struct {
			Webhook struct {
				Events []string `json:"events"`
			} `json:"webhook"`
		} `json:"createWebhook"`
		AdminSettings struct {
			ToastMilliseconds              int    `json:"toastMilliseconds"`
			ToastActionMilliseconds        int    `json:"toastActionMilliseconds"`
			DialogWriteTimeoutMilliseconds int    `json:"dialogWriteTimeoutMilliseconds"`
			ListPageSizes                  []int  `json:"listPageSizes"`
			ListPageSize                   int    `json:"listPageSize"`
			ContactPageCap                 int    `json:"contactPageCap"`
			FormatLocale                   string `json:"formatLocale"`
		} `json:"adminSettings"`
		LegalLinks struct {
			PrivacyURL string `json:"privacyUrl"`
			TermsURL   string `json:"termsUrl"`
		} `json:"legalLinks"`
	} `json:"data"`
	Errors []struct {
		Message string `json:"message"`
	} `json:"errors"`
}

// postGraph runs one graph operation against the running binary, refusing any failure.
func postGraph(t *testing.T, addr, secret, body string) graphAnswer {
	t.Helper()
	request, err := http.NewRequestWithContext(
		t.Context(), http.MethodPost, "http://"+addr+"/api/graphql", strings.NewReader(body))
	if err != nil {
		t.Fatalf("building the graph request: %v", err)
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Authorization", "Bearer "+secret)
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatalf("posting the graph request: %v", err)
	}
	defer func() { _ = response.Body.Close() }()
	answered, err := io.ReadAll(response.Body)
	if err != nil {
		t.Fatalf("reading the graph answer: %v", err)
	}
	if response.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want %d, answered %s", response.StatusCode, http.StatusOK, answered)
	}
	var envelope graphAnswer
	if err := json.Unmarshal(answered, &envelope); err != nil {
		t.Fatalf("decoding %s: %v", answered, err)
	}
	if len(envelope.Errors) > 0 {
		t.Fatalf("the graph refused the operation: %s", answered)
	}
	return envelope
}

// uploadCSV posts one CSV file through the graph multipart upload protocol.
func uploadCSV(t *testing.T, addr, secret, content string) graphAnswer {
	t.Helper()
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	const operations = `{"query":"mutation($file: Upload!) { importUpload(file: $file) { id } }",` +
		`"variables":{"file":null}}`
	for _, part := range [][2]string{
		{"operations", operations},
		{"map", `{"0":["variables.file"]}`},
	} {
		if err := form.WriteField(part[0], part[1]); err != nil {
			t.Fatalf("writing the %s part: %v", part[0], err)
		}
	}
	part, err := form.CreateFormFile("0", "leads.csv")
	if err != nil {
		t.Fatalf("creating the file part: %v", err)
	}
	if _, err := part.Write([]byte(content)); err != nil {
		t.Fatalf("writing the file part: %v", err)
	}
	if err := form.Close(); err != nil {
		t.Fatalf("closing the form: %v", err)
	}
	return postForm(t, addr, secret, form.FormDataContentType(), &body)
}

// postForm posts a multipart body to the graph, refusing any failure.
func postForm(t *testing.T, addr, secret, contentType string, body io.Reader) graphAnswer {
	t.Helper()
	request, err := http.NewRequestWithContext(
		t.Context(), http.MethodPost, "http://"+addr+"/api/graphql", body)
	if err != nil {
		t.Fatalf("building the upload request: %v", err)
	}
	request.Header.Set("Content-Type", contentType)
	request.Header.Set("Authorization", "Bearer "+secret)
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatalf("posting the upload: %v", err)
	}
	defer func() { _ = response.Body.Close() }()
	answered, err := io.ReadAll(response.Body)
	if err != nil {
		t.Fatalf("reading the upload answer: %v", err)
	}
	if response.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want %d, answered %s", response.StatusCode, http.StatusOK, answered)
	}
	var envelope graphAnswer
	if err := json.Unmarshal(answered, &envelope); err != nil {
		t.Fatalf("decoding %s: %v", answered, err)
	}
	if len(envelope.Errors) > 0 {
		t.Fatalf("the graph refused the upload: %s", answered)
	}
	return envelope
}

// servedBinary starts the real binary on its own database plus extra settings, answering its address and token.
func servedBinary(t *testing.T, databaseURL string, extra ...string) (string, string) {
	t.Helper()
	binary, env := testkit.CoverBinary(t, "ALPHONE_", "alphone")
	createUser := exec.Command(binary,
		"account:create-admin", "-email", "admin@example.com", "-name", "Admin", "-role", "admin")
	createUser.Dir = t.TempDir()
	createUser.Env = append(env, "ALPHONE_DATABASE_URL="+databaseURL)
	createUser.Stdin = strings.NewReader("correct horse battery\n")
	if err := createUser.Run(); err != nil {
		t.Fatalf("account:create-admin: %v", err)
	}
	return servedSeededBinary(t, databaseURL, extra...)
}

func TestMainBinaryDeliversToAReceiverTheOperatorAllowed(t *testing.T) {
	t.Parallel()

	var posts atomic.Int32
	receiver := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		posts.Add(1)
		w.WriteHeader(http.StatusNoContent)
	}))
	defer receiver.Close()
	addr, secret := servedBinary(t, testDatabaseURL(t), "ALPHONE_WEBHOOK_ALLOWED_HOSTS=127.0.0.1/32")
	postGraph(t, addr, secret, `{"query":"mutation { createWebhook(url: \"`+receiver.URL+
		`/hook\", events: [\"contact.created\"]) { secret } }"}`)

	postGraph(t, addr, secret, `{"query":"mutation { createContact(name: \"Maria Perez\") { id } }"}`)

	deadline := time.Now().Add(5 * time.Second)
	for posts.Load() == 0 && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}
	if got := posts.Load(); got != 1 {
		t.Errorf("the receiver saw %d deliveries, want the allowed loopback receiver served once", got)
	}
}

func TestMainBinaryAcceptsAWebhookForAPluginEvent(t *testing.T) {
	t.Parallel()

	addr, secret := servedBinary(t, testDatabaseURL(t))

	listed := postGraph(t, addr, secret, `{"query":"{ webhookEvents }"}`)
	created := postGraph(t, addr, secret, `{"query":"mutation { createWebhook(url: \"https://example.com/hook\", `+
		`events: [\"whatsapp.message.received\"]) { webhook { events } } }"}`)

	if !slices.Contains(listed.Data.WebhookEvents, "whatsapp.message.received") {
		t.Errorf("webhookEvents = %v, want the event the WhatsApp plugin declares", listed.Data.WebhookEvents)
	}
	if got := created.Data.CreateWebhook.Webhook.Events; !slices.Equal(got, []string{"whatsapp.message.received"}) {
		t.Errorf("the webhook carries %v, want the plugin event", got)
	}
}

// servedSeededBinary starts the real binary on a database already holding the admin, adding extra to its environment.
func servedSeededBinary(t *testing.T, databaseURL string, extra ...string) (string, string) {
	t.Helper()
	binary, env := testkit.CoverBinary(t, "ALPHONE_", "alphone")
	var minted bytes.Buffer
	token := exec.Command(binary, "token:create", "-email", "admin@example.com", "-name", "exec")
	token.Dir = t.TempDir()
	token.Env = append(env, "ALPHONE_DATABASE_URL="+databaseURL)
	token.Stdout = &minted
	if err := token.Run(); err != nil {
		t.Fatalf("token:create: %v", err)
	}
	addr := testkit.FreeAddr(t)
	serve := exec.Command(binary, "serve")
	serve.Dir = t.TempDir()
	serve.Env = append(env,
		"ALPHONE_DATABASE_URL="+databaseURL,
		"ALPHONE_ADDR="+addr,
		"ALPHONE_WHATSAPP_VERIFY_TOKEN=e2e-secret",
		"ALPHONE_WHATSAPP_APP_SECRET=e2e-app-secret",
	)
	serve.Env = append(serve.Env, extra...)
	if err := serve.Start(); err != nil {
		t.Fatalf("starting alphone: %v", err)
	}
	t.Cleanup(func() { _ = serve.Process.Kill() })
	waitForServer(t, "http://"+addr)
	return addr, tokenSecret(t, minted.String())
}

func TestMainBinaryServesARuntimeDefinedField(t *testing.T) {
	t.Parallel()

	addr, secret := servedBinary(t, testDatabaseURL(t))

	defined := postGraph(t, addr, secret,
		`{"query":"mutation { defineField(name: \"birthDate\", label: \"Birth date\", kind: DATE) { id } }"}`)
	if defined.Data.DefineField.ID == "" {
		t.Fatal("defineField answered no id, want the definition stored")
	}
	created := postGraph(t, addr, secret,
		`{"query":"mutation { createContact(name: \"Maria Perez\") { id } }"}`)
	if created.Data.CreateContact.ID == "" {
		t.Fatal("createContact answered no id, want a contact to read the field back from")
	}

	read := postGraph(t, addr, secret,
		`{"query":"{ contacts(first: 1) { edges { node { name birthDate } } } }"}`)

	if read.Data.Contacts == nil {
		t.Fatal("the read answered no contacts, want the connection served")
	}
	if len(read.Data.Contacts.Edges) == 0 {
		t.Fatal("the read answered no contact, want the seeded contact")
	}
	node := read.Data.Contacts.Edges[0].Node
	if _, selected := node["birthDate"]; !selected {
		t.Errorf("node = %v, want birthDate answered by the running binary's widened schema", node)
	}
}

func TestMainBinaryAnswersTheCallersTenant(t *testing.T) {
	t.Parallel()

	addr, secret := servedBinary(t, testDatabaseURL(t))

	read := postGraph(t, addr, secret, `{"query":"{ tenant { id name } }"}`)

	if read.Data.Tenant.Name != "Default" {
		t.Errorf("tenant = %q, want Default answered by the running binary", read.Data.Tenant.Name)
	}
	if read.Data.Tenant.ID == "" {
		t.Error("the tenant carries no id, want the fixed default identifier")
	}
}

func TestMainBinaryAnswersTheCallersRole(t *testing.T) {
	t.Parallel()

	addr, secret := servedBinary(t, testDatabaseURL(t))

	read := postGraph(t, addr, secret, `{"query":"{ me { role } }"}`)

	if read.Data.Me.Role != role.Admin.String() {
		t.Errorf("role = %q, want %q carried by the running binary", read.Data.Me.Role, role.Admin.String())
	}
}

func TestMainBinaryHandsThePluginsTheConfiguredPageSize(t *testing.T) {
	t.Parallel()

	addr, secret := servedBinary(t, testDatabaseURL(t), "ALPHONE_GRAPH_PAGE_SIZE=2")
	uploaded := uploadCSV(t, addr, secret,
		"Name\nRow One\nRow Two\nRow Three\n")

	read := postGraph(t, addr, secret, `{"query":"{ importJob(id: \"`+uploaded.Data.ImportUpload.ID+
		`\") { rows { position } } }"}`)

	if got := len(read.Data.ImportJob.Rows); got != 2 {
		t.Errorf("rows without a limit = %d, want the configured page of 2", got)
	}
}

func TestMainBinaryImportsASpreadsheetColumnIntoAField(t *testing.T) {
	t.Parallel()

	addr, secret := servedBinary(t, testDatabaseURL(t))
	postGraph(t, addr, secret,
		`{"query":"mutation { defineField(name: \"birthDate\", label: \"Birth date\", kind: DATE) { id } }"}`)

	listed := postGraph(t, addr, secret, `{"query":"{ importFields { name } }"}`)
	var mappable bool
	for _, field := range listed.Data.ImportFields {
		mappable = mappable || field.Name == "birthDate"
	}
	if !mappable {
		t.Fatalf("importFields = %v, want the defined field mappable in the real binary", listed.Data.ImportFields)
	}

	uploaded := uploadCSV(t, addr, secret,
		"Name,Email,Birth date\nMaria Perez,maria@example.com,1990-04-17\n")
	if uploaded.Data.ImportUpload.ID == "" {
		t.Fatal("importUpload answered no id, want the spreadsheet staged")
	}
	postGraph(t, addr, secret, `{"query":"mutation { importSetMapping(id: \"`+uploaded.Data.ImportUpload.ID+
		`\", assignments: [{column: 0, field: \"name\"}, {column: 1, field: \"email\"},`+
		` {column: 2, field: \"birthDate\"}]) { id } }"}`)
	committed := postGraph(t, addr, secret,
		`{"query":"mutation { importCommit(id: \"`+uploaded.Data.ImportUpload.ID+
			`\") { imported failed } }"}`)

	if committed.Data.ImportCommit.Imported != 1 {
		t.Fatalf("imported = %d, failed = %d, want the row imported",
			committed.Data.ImportCommit.Imported, committed.Data.ImportCommit.Failed)
	}
	read := postGraph(t, addr, secret,
		`{"query":"{ contacts(first: 5) { edges { node { name birthDate } } } }"}`)
	if read.Data.Contacts == nil || len(read.Data.Contacts.Edges) == 0 {
		t.Fatal("the read answered no contacts, want the imported contact")
	}
	node := read.Data.Contacts.Edges[0].Node
	if node["birthDate"] != "1990-04-17" {
		t.Errorf("birthDate = %#v, want the imported cell served by the real binary", node["birthDate"])
	}
}

func TestMainBinaryAdvertisesTheBuildVersionOverMCP(t *testing.T) {
	t.Parallel()

	binary, env := testkit.CoverBinary(t, "ALPHONE_", "alphone")
	databaseURL := testDatabaseURL(t)
	createUser := exec.Command(binary,
		"account:create-admin", "-email", "admin@example.com", "-name", "Admin", "-role", "admin")
	createUser.Dir = t.TempDir()
	createUser.Env = append(env, "ALPHONE_DATABASE_URL="+databaseURL)
	createUser.Stdin = strings.NewReader("correct horse battery\n")
	if err := createUser.Run(); err != nil {
		t.Fatalf("account:create-admin: %v", err)
	}
	var stdout bytes.Buffer
	mint := exec.Command(binary, "token:create", "-email", "admin@example.com", "-name", "agent")
	mint.Dir = t.TempDir()
	mint.Env = append(env, "ALPHONE_DATABASE_URL="+databaseURL)
	mint.Stdout = &stdout
	if err := mint.Run(); err != nil {
		t.Fatalf("token:create: %v", err)
	}
	addr := testkit.FreeAddr(t)
	serve := exec.Command(binary, "serve")
	serve.Dir = t.TempDir()
	serve.Env = append(env,
		"ALPHONE_DATABASE_URL="+databaseURL,
		"ALPHONE_ADDR="+addr,
		"ALPHONE_WHATSAPP_VERIFY_TOKEN=e2e-secret",
		"ALPHONE_WHATSAPP_APP_SECRET=e2e-app-secret",
	)
	if err := serve.Start(); err != nil {
		t.Fatalf("starting alphone: %v", err)
	}
	t.Cleanup(func() { _ = serve.Process.Kill() })
	waitForServer(t, "http://"+addr)

	client := mcp.NewClient(&mcp.Implementation{Name: "exec-test", Version: "test"}, nil)
	session, err := client.Connect(t.Context(), &mcp.StreamableClientTransport{
		Endpoint:   "http://" + addr + "/api/mcp",
		HTTPClient: &http.Client{Transport: bearerTransport{secret: tokenSecret(t, stdout.String())}},
	}, nil)
	if err != nil {
		t.Fatalf("connecting over MCP: %v", err)
	}
	t.Cleanup(func() { _ = session.Close() })

	served := session.InitializeResult().ServerInfo.Version
	if served != version.Version() {
		t.Errorf("advertised version = %q, want %q", served, version.Version())
	}
}

func TestMainBinaryTokenReportsFailure(t *testing.T) {
	t.Parallel()

	binary, env := testkit.CoverBinary(t, "ALPHONE_", "alphone")
	var stderr bytes.Buffer
	cmd := exec.Command(binary, "token:list", "-email", "admin@example.com")
	cmd.Dir = t.TempDir()
	cmd.Env = env
	cmd.Stderr = &stderr

	err := cmd.Run()

	var exitErr *exec.ExitError
	if !errors.As(err, &exitErr) || exitErr.ExitCode() != 1 {
		t.Fatalf("token:list without configuration: %v, want exit code 1", err)
	}
	if !strings.Contains(stderr.String(), "ALPHONE_DATABASE_URL is required") {
		t.Errorf("stderr = %q, want it to report the missing database URL", stderr.String())
	}
}

func TestMainBinaryTokenCreatesAToken(t *testing.T) {
	t.Parallel()

	binary, env := testkit.CoverBinary(t, "ALPHONE_", "alphone")
	databaseURL := testDatabaseURL(t)
	createUser := exec.Command(binary,
		"account:create-admin", "-email", "admin@example.com", "-name", "Admin", "-role", "admin")
	createUser.Dir = t.TempDir()
	createUser.Env = append(env, "ALPHONE_DATABASE_URL="+databaseURL)
	createUser.Stdin = strings.NewReader("correct horse battery\n")
	if err := createUser.Run(); err != nil {
		t.Fatalf("account:create-admin: %v", err)
	}
	var stdout, stderr bytes.Buffer
	cmd := exec.Command(binary, "token:create", "-email", "admin@example.com", "-name", "n8n")
	cmd.Dir = t.TempDir()
	cmd.Env = append(env, "ALPHONE_DATABASE_URL="+databaseURL)
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr

	if err := cmd.Run(); err != nil {
		t.Fatalf("token:create: %v, stderr: %s", err, stderr.String())
	}

	if !strings.Contains(stdout.String(), "a1_") {
		t.Errorf("stdout = %q, want it to print the secret", stdout.String())
	}
}

func TestMainBinaryTokenRevokeOnlyPreviewsUntilYes(t *testing.T) {
	t.Parallel()

	binary, env := testkit.CoverBinary(t, "ALPHONE_", "alphone")
	databaseURL := testDatabaseURL(t)
	env = append(env, "ALPHONE_DATABASE_URL="+databaseURL)
	createUser := exec.Command(binary,
		"account:create-admin", "-email", "admin@example.com", "-name", "Admin", "-role", "admin")
	createUser.Dir = t.TempDir()
	createUser.Env = env
	createUser.Stdin = strings.NewReader("correct horse battery\n")
	if err := createUser.Run(); err != nil {
		t.Fatalf("account:create-admin: %v", err)
	}
	var minted bytes.Buffer
	mint := exec.Command(binary, "token:create", "-email", "admin@example.com", "-name", "n8n")
	mint.Dir = t.TempDir()
	mint.Env = env
	mint.Stdout = &minted
	if err := mint.Run(); err != nil {
		t.Fatalf("token:create: %v", err)
	}
	secret := tokenSecret(t, minted.String())
	held := storedToken(t, databaseURL, secret)
	var stdout, stderr bytes.Buffer
	cmd := exec.Command(binary, "token:revoke", "-email", "admin@example.com", "-id", held.ID.String())
	cmd.Dir = t.TempDir()
	cmd.Env = env
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr

	if err := cmd.Run(); err != nil {
		t.Fatalf("token:revoke: %v, stderr: %s", err, stderr.String())
	}

	want := "would revoke token " + held.ID.String() + " (n8n) of admin@example.com\n"
	if stdout.String() != want || stderr.String() != "alphone: dry run, nothing changed, pass -yes to apply\n" {
		t.Errorf("token:revoke stdout %q, stderr %q, want %q and a dry run", stdout.String(), stderr.String(), want)
	}
	if kept := storedToken(t, databaseURL, secret); kept.ID != held.ID {
		t.Errorf("the secret finds the stored token %v after the preview, want %v kept", kept.ID, held.ID)
	}
}

func TestMainBinarySaysAnOldTokenSpellingIsDeprecated(t *testing.T) {
	t.Parallel()

	binary, env := testkit.CoverBinary(t, "ALPHONE_", "alphone")
	databaseURL := testDatabaseURL(t)
	createUser := exec.Command(binary,
		"account:create-admin", "-email", "admin@example.com", "-name", "Admin", "-role", "admin")
	createUser.Dir = t.TempDir()
	createUser.Env = append(env, "ALPHONE_DATABASE_URL="+databaseURL)
	createUser.Stdin = strings.NewReader("correct horse battery\n")
	if err := createUser.Run(); err != nil {
		t.Fatalf("account:create-admin: %v", err)
	}
	var stdout, stderr bytes.Buffer
	cmd := exec.Command(binary, "token", "create", "-email", "admin@example.com", "-name", "n8n")
	cmd.Dir = t.TempDir()
	cmd.Env = append(env, "ALPHONE_DATABASE_URL="+databaseURL)
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr

	if err := cmd.Run(); err != nil {
		t.Fatalf("token create: %v, stderr: %s", err, stderr.String())
	}

	if !strings.Contains(stdout.String(), "\nsecret: a1_") {
		t.Errorf("stdout = %q, want the old spelling to still print the secret", stdout.String())
	}
	if want := `alphone: "token create" is deprecated, use "token:create"`; !strings.Contains(stderr.String(), want) {
		t.Errorf("stderr = %q, want it to carry %q", stderr.String(), want)
	}
}
