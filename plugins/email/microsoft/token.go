// SPDX-License-Identifier: Elastic-2.0

package microsoft

import (
	"context"
	"crypto/sha256"
	"net/url"
	"time"

	"golang.org/x/oauth2"
	"golang.org/x/oauth2/clientcredentials"
)

// Credentials are what an app signs in to one organisation with.
type Credentials struct {
	// TenantID is the id of the organisation, Microsoft's Directory (tenant) ID.
	TenantID string
	// ClientID is the id of the app, Microsoft's Application (client) ID.
	ClientID string
	// ClientSecret is the secret of the app.
	ClientSecret string
}

// tokenKey names the credentials a token belongs to without their secret.
type tokenKey struct {
	// tenantID is the id of the organisation.
	tenantID string
	// clientID is the id of the app.
	clientID string
	// secretHash is the hash of the secret.
	secretHash [sha256.Size]byte
}

// tokenKey returns the key the cache keeps the token of the credentials under.
func (c Credentials) tokenKey() tokenKey {
	return tokenKey{tenantID: c.TenantID, clientID: c.ClientID, secretHash: sha256.Sum256([]byte(c.ClientSecret))}
}

// token returns a token of credentials that outlives one download, a new one when the cache holds none.
func (c *Client) token(ctx context.Context, credentials Credentials) (*oauth2.Token, error) {
	key := credentials.tokenKey()
	if token, ok := c.tokens.Get(key); ok && time.Until(token.Expiry) > c.cfg.DownloadTimeout {
		return token, nil
	}
	ctx, cancel := context.WithTimeoutCause(ctx, c.cfg.RequestTimeout, errTimeout)
	defer cancel()
	config := clientcredentials.Config{
		ClientID:     credentials.ClientID,
		ClientSecret: credentials.ClientSecret,
		TokenURL:     c.cfg.LoginURL.JoinPath(url.PathEscape(credentials.TenantID), "oauth2/v2.0/token").String(),
		Scopes:       []string{c.cfg.GraphURL.Scheme + "://" + c.cfg.GraphURL.Host + "/.default"},
		AuthStyle:    oauth2.AuthStyleInParams,
	}
	token, err := config.Token(context.WithValue(ctx, oauth2.HTTPClient, c.http))
	if err != nil {
		return nil, tokenError(ctx, err)
	}
	c.tokens.Add(key, token)
	return token, nil
}
