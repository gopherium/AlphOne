// SPDX-License-Identifier: Elastic-2.0

package graphroot

import (
	"errors"
	"fmt"

	"github.com/gopherium/framework/pluginkit"

	"github.com/gopherium/alphone/sdk"
)

// All registers every compiled plugin with deps, returning the ones that registered and each failure.
func All(deps sdk.Deps) ([]sdk.Plugin, error) {
	return Register(Registrations, func(string) sdk.Deps { return deps })
}

// Register registers each plugin in list with deps from forID, returning the ones that registered and each failure.
func Register(list []pluginkit.Registration[sdk.Deps, sdk.Plugin], forID func(string) sdk.Deps) ([]sdk.Plugin, error) {
	plugins := make([]sdk.Plugin, 0, len(list))
	var failed []error
	for _, entry := range list {
		plugin, err := entry.Register(forID(entry.ID))
		if err != nil {
			failed = append(failed, fmt.Errorf("plugin %s: %w", entry.ID, err))
			continue
		}
		plugins = append(plugins, plugin)
	}
	return plugins, errors.Join(failed...)
}
