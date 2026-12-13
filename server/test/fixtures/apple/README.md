TEST ONLY certificates for test/billing.apple.test.ts (generated with openssl, EC P-256).
They are NOT Apple certificates and are never loaded by the server: production only trusts
roots in server/assets/apple whose SHA-256 fingerprint matches Apple Root CA G3.
"good" is the trusted test chain; "evil" is an unrelated chain used for the bad-chain test.
