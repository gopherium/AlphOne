// SPDX-License-Identifier: Elastic-2.0

package graphroot_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/gopherium/alphone/internal/graphres"
	"github.com/gopherium/alphone/internal/graphroot"
	"github.com/gopherium/alphone/sdk"
)

// graphPluginIDs returns the id of every graphql plugin under each plugin root of a tree, in the wiring's order.
func graphPluginIDs(t *testing.T, tree string) []string {
	t.Helper()
	var ids []string
	for _, root := range []string{"plugins", "enterprise"} {
		entries, err := os.ReadDir(filepath.Join(tree, root))
		if err != nil {
			t.Fatalf("reading the plugin root %s: %v", root, err)
		}
		for _, entry := range entries {
			if !entry.IsDir() {
				continue
			}
			if manifest := readGraphManifest(t, filepath.Join(tree, root, entry.Name(), "plugin.json")); manifest.GraphQL {
				ids = append(ids, manifest.ID)
			}
		}
	}
	return ids
}

// graphManifest is the part of a plugin.json the graph wiring reads.
type graphManifest struct {
	ID      string `json:"id"`
	GraphQL bool   `json:"graphql"`
}

// readGraphManifest returns the graph part of one plugin.json.
func readGraphManifest(t *testing.T, path string) graphManifest {
	t.Helper()
	manifestJSON, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("reading %s: %v", path, err)
	}
	var manifest graphManifest
	if err := json.Unmarshal(manifestJSON, &manifest); err != nil {
		t.Fatalf("parsing %s: %v", path, err)
	}
	return manifest
}

// writeManifest writes one plugin.json of a temporary tree, creating its folder.
func writeManifest(t *testing.T, dir, manifest string) {
	t.Helper()
	if err := os.MkdirAll(dir, 0o750); err != nil {
		t.Fatalf("creating %s: %v", dir, err)
	}
	if err := os.WriteFile(filepath.Join(dir, "plugin.json"), []byte(manifest), 0o600); err != nil {
		t.Fatalf("writing the manifest in %s: %v", dir, err)
	}
}

// allPlugins returns every compiled plugin, stopped once the test ends.
func allPlugins(t *testing.T) []sdk.Plugin {
	t.Helper()
	plugins, err := graphroot.All(sdk.Deps{DatabaseURL: lazyURL})
	stopRegistered(t, plugins)
	if err != nil {
		t.Fatalf("All() error = %v, want nil", err)
	}
	return plugins
}

// pluginsWithIDs returns the plugins whose id is one of ids.
func pluginsWithIDs(plugins []sdk.Plugin, ids []string) []sdk.Plugin {
	return slices.DeleteFunc(slices.Clone(plugins), func(plugin sdk.Plugin) bool {
		return !slices.Contains(ids, plugin.ID())
	})
}

func TestGraphPluginIDsFollowTheOrderTheWiringReads(t *testing.T) {
	t.Parallel()

	tree := t.TempDir()
	writeManifest(t, filepath.Join(tree, "plugins", "beta"), `{"id": "beta", "backend": "b", "graphql": true}`)
	writeManifest(t, filepath.Join(tree, "plugins", "alpha"), `{"id": "alpha", "backend": "a", "graphql": true}`)
	writeManifest(t, filepath.Join(tree, "plugins", "quiet"), `{"id": "quiet", "backend": "q"}`)
	writeManifest(t, filepath.Join(tree, "outside", "linked"), `{"id": "linked", "backend": "l", "graphql": true}`)
	if err := os.Symlink(filepath.Join(tree, "outside", "linked"), filepath.Join(tree, "plugins", "linked")); err != nil {
		t.Fatalf("linking a plugin folder: %v", err)
	}
	writeManifest(t, filepath.Join(tree, "enterprise", "extra"), `{"id": "extra", "backend": "e", "graphql": true}`)
	if err := os.WriteFile(filepath.Join(tree, "enterprise", "README.md"), []byte("Extra plugins.\n"), 0o600); err != nil {
		t.Fatalf("writing a file beside the plugin folders: %v", err)
	}

	got := graphPluginIDs(t, tree)

	if want := []string{"alpha", "beta", "extra"}; !slices.Equal(got, want) {
		t.Errorf("graphPluginIDs() = %q, want %q", got, want)
	}
}

func TestFromPluginsRequiresEveryGraphPlugin(t *testing.T) {
	t.Parallel()

	plugins := allPlugins(t)
	ids := graphPluginIDs(t, filepath.Join("..", ".."))
	if len(ids) == 0 {
		t.Fatal("found no graphql plugin, want the manifests read")
	}

	for i, id := range ids {
		previousIDs := ids[:i]
		_, err := graphroot.FromPlugins(nil, pluginsWithIDs(plugins, previousIDs))
		wantErrPart := "the " + strings.ReplaceAll(id, "-", "_") + " resolver sets"
		if err == nil || !strings.Contains(err.Error(), wantErrPart) {
			t.Errorf("FromPlugins(%v) error = %v, want one naming %s", previousIDs, err, wantErrPart)
		}
	}
}

func TestFromPluginsReturnsARootWithEveryResolverSet(t *testing.T) {
	t.Parallel()

	root, err := graphroot.FromPlugins(&graphres.Resolver{}, allPlugins(t))

	if err != nil {
		t.Fatalf("FromPlugins() error = %v, want nil", err)
	}
	for method, boundMethod := range reflect.ValueOf(root).Methods() {
		if resolverSet := boundMethod.Call(nil)[0]; resolverSet.IsNil() {
			t.Errorf("%s() = nil, want a resolver set", method.Name)
		}
	}
}
