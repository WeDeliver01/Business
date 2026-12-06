// Command api is the Mind your Business HTTP API.
//
//	api            serve (runs pending migrations first unless MIGRATE_ON_START=false)
//	api migrate    run migrations and exit
//	api healthcheck  exit 0 when the local server answers /readyz (for container health checks)
//	api grant-admin EMAIL   give a person the platform console (they register in the web app first)
//	api revoke-admin EMAIL  take that away again
//	api list-admins         list platform admins
package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/wedeliver01/business-os/services/api/internal/console"
	"github.com/wedeliver01/business-os/services/api/internal/platform/config"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/platform/mailer"
	"github.com/wedeliver01/business-os/services/api/internal/server"
	"github.com/wedeliver01/business-os/services/api/migrations"
)

// version is set at build time with -ldflags "-X main.version=..."; logged at start-up.
var version = "dev"

func main() {
	if len(os.Args) > 1 && os.Args[1] == "healthcheck" {
		os.Exit(healthcheck())
	}
	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo})))
	if err := run(); err != nil {
		slog.Error("fatal", "err", err)
		os.Exit(1)
	}
}

func run() error {
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	cmd := "serve"
	if len(os.Args) > 1 {
		cmd = os.Args[1]
	}
	if cmd == "migrate" || (cmd == "serve" && os.Getenv("MIGRATE_ON_START") != "false") {
		if err := database.Migrate(ctx, cfg.MigrateURL, migrations.FS); err != nil {
			return err
		}
		slog.Info("migrations applied")
		if cmd == "migrate" {
			return nil
		}
	}
	db, err := database.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer db.Close()
	switch cmd {
	case "grant-admin", "revoke-admin":
		if len(os.Args) != 3 {
			return fmt.Errorf("usage: api %s EMAIL", cmd)
		}
		return setPlatformAdmin(ctx, db, os.Args[2], cmd == "grant-admin")
	case "list-admins":
		return listAdmins(ctx, db)
	}
	var mail mailer.Mailer = &mailer.Log{}
	if cfg.SMTPHost != "" {
		mail = &mailer.SMTP{Host: cfg.SMTPHost, Port: cfg.SMTPPort, Username: cfg.SMTPUsername, Password: cfg.SMTPPassword, From: cfg.MailFrom}
		slog.Info("email via smtp", "host", cfg.SMTPHost, "port", cfg.SMTPPort)
	} else if cfg.Production() {
		slog.Warn("SMTP_HOST is not set: invitations and password resets are logged, not delivered")
	}
	h, err := server.New(server.Deps{Config: cfg, DB: db, Mailer: mail, Jobs: ctx})
	if err != nil {
		return err
	}
	srv := &http.Server{Addr: cfg.HTTPAddr, Handler: h, ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 60 * time.Second,
		WriteTimeout: 120 * time.Second, IdleTimeout: 120 * time.Second}
	go func() {
		<-ctx.Done()
		shutdown, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutdown)
	}()
	slog.Info("listening", "addr", cfg.HTTPAddr, "env", cfg.Env, "version", version)
	if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

// setPlatformAdmin gives an existing account the platform console, or takes it away. Nothing in
// the web app can grant it. Using the console also needs two-step sign-in.
func setPlatformAdmin(ctx context.Context, db *database.DB, email string, on bool) error {
	if on {
		if err := console.Grant(ctx, db, email); err != nil {
			return err
		}
		fmt.Printf("%s is a platform admin. They open /admin; the console asks them to turn on two-step sign-in first.\n", email)
		return nil
	}
	if err := console.Revoke(ctx, db, email); err != nil {
		return err
	}
	fmt.Printf("%s is no longer a platform admin.\n", email)
	return nil
}

func listAdmins(ctx context.Context, db *database.DB) error {
	admins, err := console.Admins(ctx, db)
	if err != nil {
		return err
	}
	if len(admins) == 0 {
		fmt.Println("no platform admins yet")
	}
	for _, a := range admins {
		mfa := "two-step sign-in off"
		if a.MFAEnabled {
			mfa = "two-step sign-in on"
		}
		fmt.Printf("%s\t%s\t%s\n", a.Email, a.FullName, mfa)
	}
	return nil
}

// healthcheck lets a distroless image, which has no shell or curl, report readiness.
func healthcheck() int {
	addr := os.Getenv("HTTP_ADDR")
	if addr == "" {
		addr = ":8080"
	}
	if addr[0] == ':' {
		addr = "127.0.0.1" + addr
	}
	c := http.Client{Timeout: 3 * time.Second}
	res, err := c.Get("http://" + addr + "/readyz")
	if err != nil {
		return 1
	}
	_ = res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return 1
	}
	return 0
}
