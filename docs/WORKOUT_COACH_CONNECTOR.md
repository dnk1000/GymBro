# GymBro Coach connection · #61

The owner requested live ChatGPT phone coaching under the approved [coach architecture](WORKOUT_COACH_ARCHITECTURE.md) and [issue 61](https://github.com/dnk1000/GymBro/issues/61). This Change Level 3 candidate implements the external adapter only. Its acceptance is independent of any V3 application release. The Vercel runtime, database schema, original import flow and GymBro user interface stay unchanged.

## Phone setup

1. Open the private GymBro Coach Site in the same ChatGPT account as the phone. Enter the existing GymBro email. Copy the fresh, unopened sign-in link from the email and paste it only into the private connection page. A numeric email code also works if configured. Never put credentials in a chat.
2. Install or connect GymBro Coach under personal plugins if needed. On the phone, select that plugin. Start with “Read my last workout and check for an active session. Make no changes.” Verify the answer against GymBro.
3. Use natural language to start, report sets, correct them or stop. Review ChatGPT action prompts. Verify completion in the original app after refreshing. An unavailable plugin, account or connection is a degraded session. Retain actual sets in the conversation and use the reviewed ChatGPT Inbox fallback after reconciling any uncertain saves.
4. Disconnect on the private Site to remove its encrypted session and request local-session sign-out. Resolve pending changes first. If remote sign-out is unavailable the Site reports it separately. Removing the plugin also removes access from the chat client.

Device, plan and plugin availability require actual confirmation. This design uses a private [Sites plugin](https://help.openai.com/en/articles/20001547), with no PC, public connector, payment key or additional workout store.

## Contract

A private Site accepts stateless JSON-RPC at POST /mcp. Sites authenticates the caller. Discovery and listing contain no user records. Calls require the Site user ID from the platform and workout access requires separate GymBro sign-in. Only a browser POST to /account on the same origin can establish or revoke that link. No tool accepts credentials, owner IDs, URLs, SQL, arbitrary patch objects or RPC names.

| Tool | Boundary |
| --- | --- |
| workout_coach | Repository coaching instructions. Load once at activation. |
| context | Verified lifecycle snapshot and repository presentation. Returns active plan, current slot, ordered work, seven local calendar dates, last completed session summary, templates, IDs and scoped observations. |
| history | Same read, exact canonical exercise ID, setup, latest 20 observations and 30 sets per page. Compare dates, variants, units and equipment explicitly. |
| start, guide | startGuidedSession and enableGuidance. Resume through context. |
| select, status, substitute | selectGuidedSlot, setGuidedSlotStatus and substituteGuidedExercise. Navigation never implies completion. |
| log | logGuidedSet on current pending slot with performed=true, exact exercise, unit, weight and reps. Unreported pain stays null. Only the prepared new row receives chatgpt provenance. |
| correct | editSet with confirmed active-session membership and only performance fields. |
| note | saveScopedNote with confirmed target, scope and expectedText. |
| finish | finishGuidedSession or completeSession. Require confirmed intent and explicit allowPending for unfinished guided work. |
| resolve | Resolve the existing pending operation via gymbro_lifecycle_resolve. May cancel an uncommitted operation. |

Profile persistence (#60) and live plan reorder/duration changes (#30) have no accepted domain operations yet. Never infer missing profile facts. History editing outside the current session, unplanned logging and backup/restore remain in GymBro. The model must verify intent and reported facts. A boolean confirmation cannot independently prove what the athlete said.

## Integrity and operations

- Verify the exact production configuration from GymBro on Vercel. Pin the Supabase project and publishable key format. Verify the user through Auth and require permanent confirmed membership on the configured allowlist on each operation. Only that user's bearer token reaches the three allowed RPCs, preserving database authorization and RLS.
- The Worker bundles DOM-free domain modules from this checkout. Changes use WorkoutRepository.prepareAction, WorkoutConcurrency and the ordinary projected mutation with authoritative receipts. Every change supplies the latest revision and a request ID unique to the intent. Lost acknowledgements require context and resolve. A changed revision requires reconciliation. Never retry a lost set under a new ID until saved state is known.
- The private Site D1 table holds an opaque Site subject, a short exclusive lease, and an AES-GCM sealed session, sign-in rate timestamp and recovery marker bound to the subject. No workout cache. Before submission the marker must be durable. Recovery can survive a terminated Worker. A busy lease expires after two minutes. Preserve SESSION_KEY for upgrades and never expose tokens or raw errors. Restrict editing to the owner.
- Build with Node 24 using `node scripts/coach/build.cjs <site-worker-path>`. The private deployment artifact needs the generated worker/index.js, the immutable 0000_links migration under drizzle with its journal, D1 binding DB, mcp capability, and a secret SESSION_KEY containing 32 random bytes in base64. Include drizzle in the deployment archive. Keep the Site owner-only. Validate the packaged module and run `node --test tests/coach-connector.test.cjs`. Rebuild after changes to the underlying GymBro protocol or coaching rules. Roll back by disabling the plugin, disconnecting, or restoring a compatible private Worker version. Never roll back workout records to undo a connector deployment.
- Verify hosted reads, stale updates, concurrent devices, lost acknowledgements, duplicates, scoped notes and completion with an authorized disposable account before relying on live saves. Personal persistence tests require a verified complete backup first. Production acceptance, physical-device results and merge require separate evidence.
