# breached-passwords.txt.gz

Lower-cased, de-duplicated copy of the UK NCSC "100k most-used passwords" list
(derived from Have I Been Pwned breach corpora), as distributed by SecLists
(`Passwords/Common-Credentials/100k-most-used-passwords-NCSC.txt`, MIT licence,
https://github.com/danielmiessler/SecLists). Fetched 2026-10-02.

Used by `platform/auth/passwords.ts` to reject staff passwords that appear in the
list (brief §3.3). Refresh by re-running the fetch + normalisation in the Phase 3
commit message; never edit by hand.
