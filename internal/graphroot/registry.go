// SPDX-License-Identifier: Elastic-2.0

package graphroot

import (
	"errors"
	"fmt"

	"github.com/gopherium/framework/pluginkit"

	"github.com/gopherium/alphone/sdk"
)

// All registers every compiled plugin with deps, returning the ones that registered and an error naming each failure.
func All(deps sdk.Deps) ([]sdk.Plugin, error) {
	return Register(Registrations, func(string) sdk.Deps { return deps })
}

// Register registers each plugin with depsFor of its id, returning those that registered and an error for the rest.
func Register(
	registrations []pluginkit.Registration[sdk.Deps, sdk.Plugin], depsFor func(id string) sdk.Deps,
) ([]sdk.Plugin, error) {
	outcome := pluginkit.RegisterEach(registrations, depsFor)
	registrationErrors := make([]error, 0, len(outcome.Failed))
	for _, failure := range outcome.Failed {
		registrationErrors = append(registrationErrors, registrationError(failure))
	}
	return outcome.Registered, errors.Join(registrationErrors...)
}

// registrationError returns the plugin's own error or panic with the plugin's id in front.
func registrationError(failure pluginkit.Failure) error {
	if failure.Panicked {
		return fmt.Errorf("plugin %s: %s", failure.ID, failure.Reason)
	}
	return fmt.Errorf("plugin %s: %w", failure.ID, errors.Unwrap(failure.Err))
}
