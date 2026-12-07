.PHONY: peers test test-race cover cover-html test-uncovered lint vuln fmt generate outdated db-up db-down db-reset \
	seed dev dev-watch demo n8n n8n-down n8n-node n8n-node-local runbook s3-up s3-down test-s3 \
	e2e e2e-build e2e-serve e2e-db-reset e2e-seed e2e-reset \
	load load-build load-db-reset load-account load-reset load-serve load-seed

COVERPKGS = $(shell go list ./... | grep -v -e /internal/postgres/db -e /internal/testdb -e /internal/graphroot -e '/alphone/graph$$' -e '/alphone/graph/model$$')
UNCOVEREDPKGS = $(filter-out $(COVERPKGS),$(shell go list ./...))

test:
	go test ./...

test-race:
	go test -race ./...

peers:
	pnpm peers check

lint:
	golangci-lint run
	go run ./cmd/doclint

vuln:
	GOWORK=off go tool govulncheck ./...

fmt:
	golangci-lint fmt

generate:
	go run ./cmd/pluginwire
	GOWORK=off go tool sqlc generate
	GOWORK=off go tool gqlgen generate
	go run ./cmd/schemagen
	pnpm exec graphql-codegen --config codegen.ts

pot:
	pnpm --filter @alphone/frontend exec node scripts/write-pot.ts

catalogs:
	pnpm --filter @alphone/frontend exec node scripts/write-catalogs.ts

translations: pot
	cd frontend && node --env-file-if-exists=$(CURDIR)/.env scripts/sync-translations.ts

translations-push: pot
	cd frontend && node --env-file-if-exists=$(CURDIR)/.env scripts/push-translations.ts

translations-retire: pot
	cd frontend && node --env-file-if-exists=$(CURDIR)/.env scripts/retire-translations.ts

outdated:
	@echo "=== direct Go modules with updates ==="
	@go list -m -u -f '{{if and (not .Indirect) .Update}}  {{.Path}}: {{.Version}} -> {{.Update.Version}}{{end}}' all 2>/dev/null | grep . || echo "  (all current)"
	@echo "=== npm packages with updates (workspace) ==="
	@pnpm -r outdated 2>/dev/null || true
	@echo "=== go tool dependencies (versioned in go.mod) ==="
	@go list -m -u -f '{{if .Update}}  {{.Path}}: {{.Version}} -> {{.Update.Version}}{{else}}  {{.Path}}: {{.Version}} (current){{end}}' \
		$$(sed -n '/^tool (/,/^)/p' go.mod | grep -v '^tool\|^)' | tr -d '\t ' \
			| xargs -r -n1 go list -f '{{.Module.Path}}' 2>/dev/null | sort -u) 2>/dev/null || true
	@echo "=== pinned tools to review by hand ==="
	@echo "  go directive / installed:  $$(sed -n 's/^go //p' go.mod) / $$(go env GOVERSION)"
	@echo "  also: golangci-lint-action + setup-go + pnpm packageManager,"
	@echo "        the postgres docker image, and @wordpress/* (curated vs CHANGELOG)"

db-up:
	docker compose up -d --wait

db-down:
	docker compose down

db-reset: db-up
	printf '%s\n' \
		"SELECT format('DROP SCHEMA %I CASCADE', nspname) FROM pg_namespace" \
		"WHERE nspname IN ('core', 'auth', 'gonsole', 'storage') OR nspname LIKE 'plugin\_%' \gexec" \
		"DROP TABLE IF EXISTS public.goose_db_version;" | \
		docker compose exec -T postgres psql -U postgres -d postgres -v ON_ERROR_STOP=1
	$(MAKE) seed

n8n:
	docker compose --profile n8n up -d --wait n8n
	@echo "n8n at http://localhost:5678"

n8n-down:
	docker compose --profile n8n down n8n

S3_TEST_ENV = ALPHONE_TEST_S3_ENDPOINT=http://127.0.0.1:3900 ALPHONE_TEST_S3_REGION=garage \
	ALPHONE_TEST_S3_BUCKET=test-files ALPHONE_TEST_S3_ACCESS_KEY_ID=GK0123456789abcdef01234567 \
	ALPHONE_TEST_S3_SECRET_ACCESS_KEY=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef

s3-up:
	docker compose --profile s3 up -d garage
	$(S3_TEST_ENV) bash test/s3/garage.sh "$$(docker compose --profile s3 ps -q garage)"

s3-down:
	docker compose --profile s3 down garage

test-s3: s3-up
	$(S3_TEST_ENV) go test -race -count=1 -short -timeout 5m -tags s3 ./internal/storage/...

N8N_NODE ?= n8n-nodes-alphone

n8n-node:
	docker compose exec -T n8n sh -c 'cd /home/node/.n8n/nodes && npm uninstall $(N8N_NODE) || true'
	docker compose exec -T n8n sh -c 'cd /home/node/.n8n/nodes && npm install $(N8N_NODE)@latest'
	docker compose --profile n8n restart n8n
	@docker compose exec -T n8n sh -c 'cd /home/node/.n8n/nodes && npm ls $(N8N_NODE)' || true

N8N_NODE_DIR ?= ../n8n-nodes-alphone

n8n-node-local:
	cd $(N8N_NODE_DIR) && npx n8n-node build && npm pack
	docker compose cp $(N8N_NODE_DIR)/$(N8N_NODE)-*.tgz n8n:/tmp/node.tgz
	docker compose exec -T n8n sh -c 'cd /home/node/.n8n/nodes && npm install /tmp/node.tgz'
	docker compose --profile n8n restart n8n
	@docker compose exec -T n8n sh -c \
		'grep -c "api/graphql" /home/node/.n8n/nodes/node_modules/$(N8N_NODE)/dist/nodes/AlphOne/graph.js' \
		&& echo "the graph build is installed" || echo "the graph build is NOT installed"

runbook:
	@test -n "$(ALPHONE_TOKEN)" || \
		(echo "set ALPHONE_TOKEN, mint one with: ./alphone token:create -email you@example.com -name runbook" && false)
	node test/runbook/run.ts

seed: db-up
	go run ./cmd/alphone seed -yes

dev: db-up
	go run ./cmd/alphone serve

dev-watch: db-up
	GOWORK=off go tool air

demo: db-up e2e-build
	ALPHONE_WEB_DIR=frontend/dist ./alphone serve

COVERDATA = .covdata
GOTESTFLAGS ?=

cover:
	rm -rf $(COVERDATA)
	mkdir -p $(COVERDATA)/bin $(COVERDATA)/counters
	go build -cover -covermode=atomic -coverpkg=./cmd/... -o $(COVERDATA)/bin ./cmd/alphone ./cmd/doclint ./cmd/pluginwire ./cmd/schemagen
	ALPHONE_COVER_BINDIR=$(CURDIR)/$(COVERDATA)/bin \
	ALPHONE_COVER_GOCOVERDIR=$(CURDIR)/$(COVERDATA)/counters \
	go test $(GOTESTFLAGS) -cover -covermode=atomic $(COVERPKGS) -args -test.gocoverdir=$(CURDIR)/$(COVERDATA)/counters
	@echo "=== merged unit + binary coverage ==="
	go tool covdata percent -i=$(COVERDATA)/counters
	@go tool covdata textfmt -i=$(COVERDATA)/counters -o $(COVERDATA)/cover.out
	@go tool cover -func=$(COVERDATA)/cover.out | tail -1

cover-html: cover
	go tool cover -html=$(COVERDATA)/cover.out

test-uncovered:
	go test $(GOTESTFLAGS) $(UNCOVEREDPKGS)

E2E_DB ?= alphone_e2e
E2E_DATABASE_URL ?= postgres://postgres:alphone@localhost:5433/$(E2E_DB)?sslmode=disable
E2E_EMAIL ?= e2e@example.com
E2E_NAME ?= Grace Hopper
E2E_PASSWORD ?= correct horse battery
E2E_ROLE ?= admin
E2E_TENANT_MACHINE_GRACE ?= 0s
E2E_SMTP_PORT ?= 4792
E2E_PUBLIC_URL ?= http://localhost:8080
E2E_WEBHOOK_ALLOWED_HOSTS ?= 127.0.0.1/32
E2E_ENCRYPTION_KEY ?= e2e0e2e0e2e0e2e0e2e0e2e0e2e0e2e0e2e0e2e0e2e0e2e0e2e0e2e0e2e0e2e0
E2E_PRIVACY_URL ?= https://example.com/privacy
E2E_TERMS_URL ?= https://example.com/terms
E2E_INVITES_PER_INVITER ?= 1000
E2E_INVITE_RESENDS_PER_INVITER ?= 1000
E2E_INVITES_PER_TENANT ?= 100000
E2E_INVITE_RESENDS_PER_TENANT ?= 100000

e2e-build:
	pnpm --filter @alphone/frontend build
	go build -o alphone ./cmd/alphone

e2e-serve: db-up e2e-build
	set -a && $(foreach file,$(wildcard plugins/*/e2e.env enterprise/*/e2e.env),. ./$(file) && )set +a && \
		ALPHONE_WEB_DIR=frontend/dist ALPHONE_DATABASE_URL="$(E2E_DATABASE_URL)" \
		ALPHONE_TENANT_MACHINE_GRACE="$(E2E_TENANT_MACHINE_GRACE)" \
		ALPHONE_SMTP_HOST=127.0.0.1 \
		ALPHONE_SMTP_PORT="$(E2E_SMTP_PORT)" \
		ALPHONE_SMTP_USERNAME= \
		ALPHONE_SMTP_PASSWORD= \
		ALPHONE_SMTP_FROM=crm@example.com \
		ALPHONE_SMTP_TLS=none \
		ALPHONE_MAIL_TEMPLATE_DIR= \
		ALPHONE_PUBLIC_URL="$(E2E_PUBLIC_URL)" \
		ALPHONE_WEBHOOK_ALLOWED_HOSTS="$(E2E_WEBHOOK_ALLOWED_HOSTS)" \
		ALPHONE_ENCRYPTION_KEY="$(E2E_ENCRYPTION_KEY)" \
		ALPHONE_PRIVACY_URL="$(E2E_PRIVACY_URL)" \
		ALPHONE_TERMS_URL="$(E2E_TERMS_URL)" \
		ALPHONE_INVITES_PER_INVITER="$(E2E_INVITES_PER_INVITER)" \
		ALPHONE_INVITE_RESENDS_PER_INVITER="$(E2E_INVITE_RESENDS_PER_INVITER)" \
		ALPHONE_INVITES_PER_TENANT="$(E2E_INVITES_PER_TENANT)" \
		ALPHONE_INVITE_RESENDS_PER_TENANT="$(E2E_INVITE_RESENDS_PER_TENANT)" \
		./alphone serve

e2e-db-reset: db-up
	docker compose exec -T postgres psql -U postgres -v ON_ERROR_STOP=1 \
		-c "DROP DATABASE IF EXISTS $(E2E_DB) WITH (FORCE)" \
		-c "CREATE DATABASE $(E2E_DB)"

e2e-seed: db-up e2e-build
	printf '%s\n' "$(E2E_PASSWORD)" | \
		ALPHONE_DATABASE_URL="$(E2E_DATABASE_URL)" ./alphone account:create-admin \
		-email "$(E2E_EMAIL)" -name "$(E2E_NAME)" -role "$(E2E_ROLE)"

e2e-reset: e2e-db-reset e2e-seed

e2e: e2e-reset
	ALPHONE_E2E_DATABASE_URL="$(E2E_DATABASE_URL)" \
		ALPHONE_E2E_PRIVACY_URL="$(E2E_PRIVACY_URL)" \
		ALPHONE_E2E_TERMS_URL="$(E2E_TERMS_URL)" \
		pnpm --filter @alphone/e2e exec playwright test

LOAD_DB ?= alphone_load
LOAD_DATABASE_URL ?= postgres://postgres:alphone@localhost:5433/$(LOAD_DB)?sslmode=disable
LOAD_ADDR ?= 127.0.0.1:8090
LOAD_EMAIL ?= load@example.com
LOAD_NAME ?= Maria Perez
LOAD_PASSWORD ?= correct horse battery
LOAD_ENCRYPTION_KEY ?= 10ad10ad10ad10ad10ad10ad10ad10ad10ad10ad10ad10ad10ad10ad10ad10ad
LOAD_SMTP_PORT ?= 4793
LOAD_OPERATIONS_PER_USER ?= 1000
LOAD_K6_VERSION ?= v2.4.0
LOAD_TOKEN_FILE ?= test/load/.token
LOAD_TESTS = $(if $(TEST),$(wildcard test/load/tests/$(TEST).ts),$(sort $(wildcard test/load/tests/$(or $(AREA),*)/*.ts)))
LOAD_K6 = ALPHONE_URL="http://$(LOAD_ADDR)" ALPHONE_TOKEN="$$(cat $(LOAD_TOKEN_FILE))" \
	GOWORK=off go run go.k6.io/k6/v2@$(LOAD_K6_VERSION)

load-build:
	GOWORK=off go build -o alphone ./cmd/alphone

load-db-reset: db-up
	docker compose exec -T postgres psql -U postgres -v ON_ERROR_STOP=1 \
		-c "DROP DATABASE IF EXISTS $(LOAD_DB) WITH (FORCE)" \
		-c "CREATE DATABASE $(LOAD_DB)"

load-account: db-up load-build
	printf '%s\n' "$(LOAD_PASSWORD)" | \
		ALPHONE_DATABASE_URL="$(LOAD_DATABASE_URL)" ./alphone account:create-admin \
		-email "$(LOAD_EMAIL)" -name "$(LOAD_NAME)" -role admin
	ALPHONE_DATABASE_URL="$(LOAD_DATABASE_URL)" ./alphone token:create -email "$(LOAD_EMAIL)" -name load | \
		awk '/^secret: / { print $$2 }' > $(LOAD_TOKEN_FILE)
	@test -s $(LOAD_TOKEN_FILE) || (echo "token:create printed no secret" && false)

load-reset:
	$(MAKE) load-db-reset
	$(MAKE) load-account

load-serve: db-up load-build
	ALPHONE_DATABASE_URL="$(LOAD_DATABASE_URL)" \
		ALPHONE_ADDR="$(LOAD_ADDR)" \
		ALPHONE_PUBLIC_URL="http://$(LOAD_ADDR)" \
		ALPHONE_ENCRYPTION_KEY="$(LOAD_ENCRYPTION_KEY)" \
		ALPHONE_SMTP_HOST=127.0.0.1 \
		ALPHONE_SMTP_PORT="$(LOAD_SMTP_PORT)" \
		ALPHONE_SMTP_USERNAME= \
		ALPHONE_SMTP_PASSWORD= \
		ALPHONE_SMTP_FROM=crm@example.com \
		ALPHONE_SMTP_TLS=none \
		ALPHONE_GRAPH_OPERATIONS_PER_USER="$(LOAD_OPERATIONS_PER_USER)" \
		./alphone serve

load-seed:
	@test -s $(LOAD_TOKEN_FILE) || (echo "run make load-reset first, it writes $(LOAD_TOKEN_FILE)" && false)
	$(LOAD_K6) run test/load/seed/contacts-and-tasks.ts

load:
	@test -s $(LOAD_TOKEN_FILE) || (echo "run make load-reset first, it writes $(LOAD_TOKEN_FILE)" && false)
	@test -n "$(LOAD_TESTS)" || (echo "no load test matches TEST=$(TEST) AREA=$(AREA)" && false)
	@mkdir -p test/load/results
	@exit_code=0; for file in $(LOAD_TESTS); do \
		test_path=$${file#test/load/tests/}; \
		summary_file=$$(echo "$${test_path%.ts}" | tr / -)-$$(git rev-parse --short HEAD)-$$(date -u +%Y%m%dT%H%M%SZ).json; \
		echo "== $$test_path"; \
		$(LOAD_K6) run --summary-export "test/load/results/$$summary_file" "$$file" || exit_code=1; \
	done; exit $$exit_code
