package server

import "github.com/wedeliver01/business-os/services/api/internal/ledger"

// extraModules lists the business modules beyond the ledger.
func extraModules(d Deps, led *ledger.Service) []Module {
	return nil
}
