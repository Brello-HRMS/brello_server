# Quality and load tests

Two checks, run against `BRELLO_API` (default: the uat server, which both the uat
and prod web apps use):

- **Quality** (`quality.mjs`): one user per role opens every page of the API that
  role may open, then broken input is sent on purpose. Reports server errors,
  slow and heavy pages, inconsistent responses, and whether bad input gets a
  clean 4xx. It cannot change data.
- **Load** (`brello.k6.js`, needs `brew install k6`): 1000 users split across the
  roles use every module they can open; writes go only into throwaway Work
  projects that are deleted at the end.

## Test accounts (automatic)

1. Save the mailbox that receives Brello codes (you type the password; it is
   stored only in `.secrets/`, gitignored):
   `node test/load/accounts.mjs mail`
2. Create one account per role and sign each in (codes are read from the mailbox;
   accounts use plus-addresses like `you+lt-hr@domain`):
   `node test/load/accounts.mjs setup` (add `--admin other@domain` if the admin
   is not the mailbox address)
3. After testing: `node test/load/accounts.mjs remove`

Manual alternative: `node test/load/auth.mjs login` (type each code yourself).

## Run

    node test/load/auth.mjs tokens && node test/load/quality.mjs
    VUS=50 RAMP=30s HOLD=30s DOWN=10s test/load/run.sh     # load trial
    test/load/run.sh                                       # 1000 users

Reports go to `test/load/results/`. Load options: `VUS`, `RAMP`, `HOLD`, `DOWN`,
`WRITE_RATIO` (0.25), `ROLE_WEIGHTS="Employee=55,HR=10,..."`, `LT_PROJECTS` (4).
