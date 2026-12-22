# PDC Online MCQ Testing System

A TanStack Start application for student registration, timed multiple-choice exams, and administrator-managed assessments. Lovable Cloud remains the authentication and database backend; the same app can be published through Lovable and deployed to Vercel.

## Local development

Requirements: Node.js 20 or newer and npm.

```sh
npm install
npm run dev
```

Set the environment variables below in a local `.env` file before opening the app. Do not commit `.env` or paste secret values into source files.

## Lovable Cloud configuration

Connect the existing Lovable Cloud project and retain its database and data. Configure:

| Variable                        | Use                                                         |
| ------------------------------- | ----------------------------------------------------------- |
| `SUPABASE_URL`                  | Lovable Cloud API URL used by server-side requests          |
| `SUPABASE_PUBLISHABLE_KEY`      | Public/publishable Cloud key used by the server and browser |
| `VITE_SUPABASE_URL`             | Public Cloud URL embedded in the browser build              |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Publishable Cloud key embedded in the browser build         |

The service-role key is not required by this application and must not be added to browser configuration.

The Cloud database must already have the PDC foundation schema and procedures. Before production, use Lovable's approved Cloud migration workflow to:

- Revoke default `PUBLIC`/`anon` execution on privileged RPCs while granting authenticated users only the operations they need. Revoke direct execution of trigger-only functions without disabling their triggers.
- Enforce draft-only test/question editing in database policies or guarded RPCs, not only in the UI.
- Add an admin-only results operation for any email fields sourced from `auth.users`; keep email out of `profiles`.
- Add a deadline-finalization RPC that validates a stored cron credential before finalizing expired attempts. Grant anonymous execution only if required for the Vercel scheduler, and ensure the function reveals no credential or private data.
- Ensure the existing `attempts` table remains in `supabase_realtime` with the intended RLS access.

Do not edit `drizzle/migrations`, migration metadata, generated Supabase files, or the live database manually from a local SQL client. The local foundation migration is historical project context; it is not a replacement for applying changes through Lovable Cloud.

## Vercel deployment

1. Import the repository into Vercel and set the four Lovable Cloud variables above in the Production and Preview environments as appropriate.
2. Set `CRON_SECRET` to a long, unique random value in Vercel. Configure the same value in the Lovable Cloud migration workflow's protected cron-secret storage; never put it in `VITE_*` variables.
3. Keep the repository's `vercel.json` cron schedule enabled. Vercel calls `/api/cron/finalize-expired` once per minute with its bearer authorization. The route checks `CRON_SECRET` and forwards the credential to the database finalization RPC over HTTPS. The Cloud RPC and its protected secret storage must be installed before enabling the schedule.
4. Deploy with the standard Vercel build (`npm run build`). The Vite configuration targets Nitro's Vercel preset outside Lovable builds.

The Vercel scheduler operates on the shared Lovable Cloud database, so exams started from either the Vercel deployment or the Lovable-published app are finalized by the same Cloud procedure. Lovable publishing does not need a separate scheduler.

## Checks

```sh
npm test
npm run lint
npx tsc --noEmit
npm run build
```

Browser sign-in and Cloud-backed student/admin workflows require a configured Lovable Cloud project and suitable test accounts.
