"""Provider-neutral loyalty layer for URY.

The POS, Serve and make_invoice talk to `ury.loyalty.api`; the active provider (URY Loyalty Settings, default
`erpnext`) does the work. Other apps register providers with the `ury_loyalty_providers` hook.
"""
