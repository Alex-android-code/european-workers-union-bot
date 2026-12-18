# EWU RCC v1.0

Production base d07bae5b94fd383f97367972a6a03cd70c960094. Feature disabled by default.

## Civilian-scope release gate

Both Railway’s RCC sender and the Apps Script receiver default to no delivery. Configure the same reviewed JSON array of civilian vacancy IDs in Railway’s RCC_CIVIL_VACANCY_IDS and the Apps Script property of that name. Missing or invalid sender configuration does not initiate a connection. An unlisted vacancy is not sent or marked delivered. Leave RCC_CV_REVIEWED off until CV intake is scoped by vacancy and its deletion is verified.

The Apps Script receiver rejects intake by default unless the vacancy belongs to an independently verified, separate civilian scope. No production vacancy IDs have been approved in this change. Do not deploy or enable delivery for unverified roles, including REATECH. Verify the scope with HR before any release, and perform isolated synthetic tests only until then. Aggregate reporting must not analyze mixed or unverified recruitment data. The receiver guard does not replace privacy/deletion controls or end-to-end testing.
Run python test_rcc.py with repository dependencies. Telegram, catalogue lookup and HTTP are mocked. SQLite is real. Check JS with node --check < RCC.gs.

## Release checklist

1. Confirm actual public Python runtime and include rcc.py in its build. Verify the reviewed privacy notice covers Sheets, CV if enabled, retention and deletion. Check the existing admin IDs are authorized recruiter accounts. Keep access restricted. Do not share the workbook for role separation. Approvers can provide decisions to the recruiter separately.
2. Use a separate Apps Script deployment of RCC.gs under the existing owner. Set Script Properties RCC_ID to the isolated test workbook ID and CRM_SHARED_SECRET to the matching secret from secure storage (at least 32 characters). Never replace the legacy endpoint. Verify the deployment permits signed POSTs and rejects unsigned writes. Test replay and simultaneous writes. Never put credentials in the workbook.
3. Set RCC_SCRIPT_URL to the deployment /exec URL. RCC_REVIEWED=1 enables delivery only alongside existing reviewed intake. RCC_CV_REVIEWED=1 separately enables optional PDF file IDs in the private SQLite form. No file is downloaded or scanned. Check consent, deletion, admin access and build before release. Never run two pollers on the same Telegram token.
4. Verify a synthetic candidate only in isolation before switching RCC_ID. Do not enable live collection before addressing privacy deletion propagation, role controls and real end-to-end testing. Monitor pending records and errors. The worker retries every 60–900 seconds. A bad record can block later deliveries.
5. Candidates A:F holds pseudonymous intake. Match ID with the private bot database. Append events to Pipeline in chronological order with ID, status, date, actor, reason and next deadline. Never sort this log in place. Enter both human approvals in HR Control before recording approval. Record actual start in Onboarding F and Pipeline. Enter retention checks only when due. Keep Onboarding order stable. Extend formulas before row 1000. Reports shows rolling 24-hour and 7-day counts. Dashboard counts applications reaching a stage, including repeat applicants across different jobs.
6. Before upgrades copy the restricted workbook and back up SQLite via its backup API. Restore by disabling RCC_REVIEWED and RCC_CV_REVIEWED, reverting Railway to the base deployment and disabling the separate Apps Script deployment. Preserve databases and reconcile new records in a copy before restoring Sheets version history.
