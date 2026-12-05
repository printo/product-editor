# Editor smoke suite (Playwright)

Drives the real editor in your installed Google Chrome against the **local**
stack and a **production build** of this frontend. It is the browser half of
the safety net for splitting `page.tsx` (`docs/LARGE_FILE_SPLIT_PLAN.md`, part
2); the Jest characterization suite is the other half. Local only — GitHub
Actions is billing-locked for this org.

## Run it

```bash
cd frontend/nextjs
pnpm e2e                 # builds, starts on :3057, runs everything, stops the server
pnpm e2e:headed          # same, with a visible browser
pnpm e2e e2e/embed.spec.ts --project desktop -g "slow restore"   # one test
pnpm typecheck:e2e       # type-check the suite (the app's `pnpm typecheck` covers src/ only)
```

Needs: the local backend (`docker-compose up -d db redis backend`, published on
`127.0.0.1:8001` on this Mac), Google Chrome, and node 22 on PATH. **The
backend must allow one address at least 2000 requests a minute**: put
`API_RATE_LIMIT_PER_MINUTE=2000` in the root `.env` of the **test** stack the
suite runs against, never production's, and recreate its backend
(`docker compose up -d backend`). The suite checks this before it starts and
says so if it is missing (see the gotchas below). The
"Download renders on the server" test also needs a **Celery worker** and skips
itself without one — start a throwaway one from the current backend image:

```bash
docker run -d --name pe-e2e-worker --network product-editor_web --env-file <copy of .env without inline comments> \
  -e REDIS_URL=redis://redis:6379/0 -e REDIS_CACHE_URL=redis://redis-cache:6379/0 -e STORAGE_ROOT=/app/storage \
  -v "$PWD/../../storage:/app/storage" product-editor-backend celery-worker
docker rm -f pe-e2e-worker    # afterwards
```

Settings (env vars, all optional) are documented at the top of
`support/env.ts`: `E2E_BASE_URL`, `E2E_API_URL`, `E2E_API_KEY`,
`E2E_ENV_LOCAL` / `E2E_ROOT_ENV` (where the secrets are read from — point them
at the main checkout when running from a worktree), `E2E_LAYOUT`,
`E2E_SERVER_COMMAND` (e.g. `pnpm start -p 3057` to reuse the last build),
`E2E_SKIP_SERVER=1` (use a server you started yourself),
`E2E_SKIP_RATE_LIMIT_CHECK=1` (start although the backend's request limit is
too low for a whole run; only for a spec or two against a backend you cannot
change).

**Safety:** it refuses to run unless both the frontend and the backend are on
this machine (`E2E_ALLOW_REMOTE=1` overrides). Every order it creates is purged
at the end through the ops erasure endpoint (`global-teardown.ts`), and the run
fails if one could not be: it names the orders left behind.

## What it covers

| Spec | Journeys |
|---|---|
| `embed.spec.ts` | photos append, autosave, refresh restores them (with the photos); with a photo placed the toolbar fits from 768 to 1300 px wide (the Add Photos box and the buttons there, no control on top of another, none cut, the box inside its own frame), and a short product name ("Mug") is shown whole wherever it has the room and is never cut; a restore held 5 s is never overwritten (PR #166, timed inside the page); quantity over/under; inside a storefront page — Back posts `pe:back`, Save & Continue uploads, renders (202) and posts `pe:render_job` to the parent, and the editor sends the printo.in `frame-ancestors` policy; a non-printo.in site cannot embed it; an iPhone HEIC photo converts; the canvas editor opens and closes; a photo moved one step in the canvas editor and then held still keeps its move (it used to jump back to where the move began); the canvas editor opens with the photo selected, not the blurred fill behind it; two extra images selected together with Shift move as one, and a real render has both where they were put (needs a Celery worker); such a group leaves the main photo out with a notice, lines up as one block, and is deleted and brought back together; dragging one card onto another swaps their photos; a cut-off photo's prompt takes focus and Escape cancels the pick; a card works from the keyboard (Enter on the card opens the editor, Enter on its Remove Photo asks first) and that confirm dialog opens on Cancel, keeps Tab inside and gives focus back on Escape |
| `dashboard.spec.ts` | signed in **without a password** (a NextAuth cookie minted with the local `AUTH_SECRET`): the template grid opens the editor; Download renders on the server and saves a ZIP containing print PNGs; imposition downloads print sheets; the print-sheet window opens on Close, keeps Tab inside and gives focus back to Download on Escape; the download options and the print-sheet window cover the top bar; the toolbar pins under the top bar while the page scrolls, and with a photo placed it fits from 768 to 1300 px wide |
| `calendar.spec.ts` | a one-month-a-page calendar shows each of its 12 months as a card with its date grid (one photo makes one card, and the other eleven offer a photo of their own), a tap on a card's dates opens the day editor and not the photo editor, and the holidays are loaded from the locale the print carries; a calendar with several months to a page (the whole-year poster) keeps its 12 month tiles. Each test skips when the local calendar layout is the other kind |
| `phone.spec.ts` | on a Pixel 7 profile (touch): add photos, tap-to-swap them (checked in the autosave), open the editor sheet; the canvas editor opens with the photo selected; a tap on a second item selects it alone (nothing is selected together without a Shift key); the toolbar pins to the top while the page scrolls (no app top bar inside the iframe) |
| `templates.spec.ts` | makes a template (text + a green sticker) through the ops API on the test layout and hides it afterwards: the dashboard card counts it and a fresh design opens the picker first; in the embed `template_flow` asks first and without it nobody is asked; the embed toolbar and the dashboard toolbar, Templates button included, fit from 768 to 1300 px wide (`expectToolbarFits`: no control on top of another, none cut, no sideways scroll; the page is served a fixed 27-letter product name, `withProductName`, so the result does not turn on the local catalogue); `template_id` opens on the template, and a real render's print PNG has the sticker's colour where the sticker sits (needs a Celery worker) |
| `import-design.spec.ts` | signed in as Ops, on the Templates page: paste the JSON of a design made in the older design tool (its artwork files are answered by the test, since the server only fetches from a public host an administrator listed); the review says what it becomes; Confirm writes the layout with `create_only` and opens it in the layout editor, where the test narrows the print area by 10 mm and presses Update Layout; back on the Templates page the artwork is cut to the print area as saved and the template editor opens on the design; Create template saves it. The layout and the template are then read back from the server (one page artwork holding every picture, still a vector, with a hole for the print area), and a real render's print PNG has the page colour, the colour block around the print area and over the 10 mm taken off it, the photo in the hole and the sticker at their places, and no frame (needs a Celery worker). A layout created under the same name while the page was open is not replaced (the server's 409), and the real server's refusal to fetch from an unlisted host is said once, before any review. Its layouts are named `zz_e2e_…` and retired afterwards |
| `wrap.spec.ts` | makes a layout with a blurred bleed (a canvas that wraps round a bar) through the ops API and retires it afterwards: a test photo with a different colour on each edge goes on the card, and the card and a real render's print PNG are read at the same places (the wrap on each side, two of its corners, the print area): each has the colour of the edge beside it, a white stripe just inside one edge shows up mirrored at the wrap's outer edge, the photo is held to the print area, and the card agrees with the print; a second layout with a rounded print area checks that the card shows the wrap, not the photo, just outside the corner (needs a Celery worker) |
| `login.spec.ts` | the login form renders (never submitted — that would send credentials to the production PIA service); signed-out visitors are sent to `/login` |
| `dashboard.spec.ts`, the staff top bar | signed in as each tier (Editor, Ops, Admin) under a long name, on the dashboard, the editor page and, for Ops and Admin, the layouts page, the Templates page and a layout's own Templates page (two buttons of its own, the most any page puts in the bar): from 768 to 1366 px wide no control in the top bar is past the window's edge, covered or on top of another, no tab's label touches the edge of its tab and the highlight sits on the tab, no text has a button over it, a short page title is there and shown whole, the search box keeps a usable width, and at 768 px both tabs, Sign Out and the page's own button are still there (`expectTopBarFits` in `support/top-bar.ts`); the administrator's Django Admin link shows at 1024 px. One width is left out on purpose, 1280 on the two-button page, where the unchanged desktop layout lets a long name push the buttons onto the description |

## Gotchas found while building it

- **Run against a production build, not `pnpm dev`.** The dev bundler has broken
  paths the real app doesn't (pica's workers die under Turbopack).
- **`frame-ancestors` is baked in at build time** and *enforced* (not
  report-only). The test build adds the fake storefront origin via
  `NEXT_PUBLIC_EMBED_FRAME_ANCESTORS`; a server built without it will refuse
  the storefront tests, which is the policy working.
- **The fake storefront is a real local HTTP server**, not `page.route()`:
  Chrome treats a route-fulfilled page as public, and its Local Network Access
  checks then block it from framing localhost
  (`net::ERR_BLOCKED_BY_LOCAL_NETWORK_ACCESS_CHECKS`).
- **The whole run is one visitor to the backend.** On production nginx tells
  the API each customer's address and the API allows each address 200 requests
  a minute. Here nothing sits in front of the frontend, so every check, and
  every call the suite makes itself, reaches the backend from the same address.
  At 54 checks a whole run had its last checks fail with `429` on things they
  do not check (an embed session refused, a page saying "Layout not found."),
  and the purge at the end had been refused in part even at 39 checks, under a
  line nobody read. So the test stack raises the limit
  (`API_RATE_LIMIT_PER_MINUTE=2000`; ten times the default, a round number
  with room to grow, and the backend accepts no more than 10,000),
  `global-setup.ts` reads the limit in force from `GET /api/celery/monitor/`
  (`rate_limit.per_minute`) and refuses to start below 2000, and
  `global-teardown.ts` waits a minute and tries again if a purge is refused
  (up to three times, at two points in the clean-up, so a purge that keeps
  being refused can add about seven minutes at worst). A backend
  image built before the setting existed does not report the limit: build it
  again. With the limit raised the limiter should refuse nothing in a run. If
  a `429` still appears, read which request was refused before blaming the
  check that failed: the start-up check was skipped, or it is another of the
  API's limits (an API key's daily cap, the per-order upload limits), or the
  editor really is asking more than 2000 times a minute, which is a fault.
- **The suite picks a layout with no templates** when the local catalogue has one (`global-setup.ts`): a published template opens its picker over every fresh dashboard design. Leftover `e2e-` templates from a crashed run are hidden at setup.
- The downloaded ZIP is named by the server's `Content-Disposition`
  (`<layout>-<job id prefix>.zip`), which wins over the link's `download` name.
