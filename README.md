# EnCoder

EnCoder teaches Python, HTML and CSS to Portuguese speakers, one short lesson at a time. A mascot
teacher explains each English word in the code, and students practise with multiple choice, fill
in the blank, put the lines in order, write the code, and fix a broken machine. XP, ranks, streaks,
a daily mission with a reward chest, a review mode for past mistakes and a dictionary of learned
words keep them coming back.

It is a static site: plain HTML, CSS and JavaScript modules with no build step.
Firebase Authentication handles accounts, and each student's progress is one Firestore document
(plus a small receipt for each saved lesson).
Python runs in the browser with [Skulpt](https://skulpt.org/).

## Run it locally

Serve the repository root with any static file server and open `login.html`:

```sh
python3 -m http.server 8000
# http://localhost:8000/login.html
```

The site talks to the real Firebase project (`encoding-c67fb`), so accounts you create locally
are real accounts. Add `localhost` under Authentication > Settings > Authorized domains if
sign-in is refused.

## Project layout

| Path | What it holds |
| --- | --- |
| `*.html` | One page each: home (`index.html`), login, sign-up, dashboard, lesson map (`lessons.html`), the lesson player (`lesson.html`), Estúdio Web (`estudio.html`) and the style guide (`estilo.html`) |
| `css/base.css`, `css/app.css`, `css/lesson.css`, `css/map.css` | Layout and components for each kind of page |
| `css/vale.css`, `css/clean.css` | The look: the valley scenery, and the clean light interface on top (loaded last) |
| `js/vale.js`, `js/vale-engine.js`, `js/vale-art.js` | The pixel scenery: skies with live stars and aurora, the valley behind each unit on the map, the snowball stage in a lesson and the small living scenes (snow, smoke, fire, creatures). `vale-art.js` holds the sprites, `vale-engine.js` the particle systems, creatures and scenes, and `vale.js` puts them on the pages. It only reads the page, so no other script depends on it |
| `js/content/` | The lessons for each track. The format is described at the top of `js/content.js` |
| `js/lesson.js` | The lesson player: steps, exercises, feedback and the end-of-lesson celebration |
| `js/grading.js` | How answers are checked: Python by its output, HTML by its parsed tree, CSS by resolved values |
| `js/progress.js` | Loading and saving a student's progress |
| `js/progress-core.js` | How a finished lesson changes progress, and the transactions that save it. No Firebase imports, so the tests run it too |
| `js/estudio.js`, `js/studio-*.js`, `css/estudio.css` | Estúdio Web, where students build a website from HTML and CSS files, or a Python program, with Bit's help. `studio-project.js` (files and folders), `studio-store.js` (saving on the device), `studio-zip.js` (the download), `studio-links.js` (links between files) and `studio-bit.js` (answers to questions) have no DOM, so Node tests them |
| `js/game.js`, `js/xp.js` | Ranks, daily missions, the chest, and how much XP each lesson pays |
| `firestore.rules` | Who may read and write what. Each student can only touch their own `users/{uid}` |
| `vendor/` | Third-party code served from this site (Skulpt, CodeMirror), in folders named after their version or content |
| `tools/codemirror/` | How the CodeMirror bundle in `vendor/` is built |
| `tests/` | Content and security-rule tests, with their own `package.json` |

## Design

The site is one world, "O Vale do Bit": a snowy pixel valley seen through a clean, light interface.
Open `estilo.html` for the colours and their roles, type, buttons, answer blocks, Bit's moods,
scenes and every sprite, all rendered with the site's real CSS. Build new screens from those
pieces, and add a colour there, with a role, before using it anywhere else.

Every colour has a night version. Students pick **Tema** in Perfil: Sistema (the default, following the
device), Claro or Escuro. The choice is kept on the device under `encoder-theme` (`js/theme.js`), and a
small script at the top of every page's `<head>` sets `data-theme` on `<html>` before any stylesheet, so
no page flashes the other theme; open tabs follow a change. The valley scenery redraws with it.

Sprites follow one style: drawn by hand pixel by pixel or shaded in clean colour bands, never
speckled; light always from the upper left; a selective outline that darkens the colour it touches
(soft on the lit side, firm in shadow). Creatures face the way they move. Animation runs at a
steady 30 frames a second, only for what is on screen, and stops completely with reduced motion.

## Adding or changing lessons

Edit the track file in `js/content/` and run the content test. It plays every exercise through
the same grader students use, so it catches a solution that does not pass, a broken machine
that already works, a teach example whose output is wrong, or a lesson that would pay more XP
than the security rules accept in one save.

## Tests

From the project root, after `npm ci`:

```sh
npm run lint            # ESLint's recommended rules over the site, the tests and the tools (eslint.config.js)
npm test                # the unit tests, in Node: lesson logic, grading, the Content-Security-Policy, Estúdio's
                        # files and ZIP, Bit's answers. Needs only Node 24 and unzip, so it also runs on a tablet
```

The other tests need the packages in `tests/` (`npm ci --prefix tests`) and more of the machine:

```sh
npx --prefix tests playwright install chromium   # once, for the browser tests
npm run test:browser    # in a headless browser: lesson content, Estúdio Web (desktop and tablet), and a walk
                        # through the whole site on a phone, a tablet and a laptop (screenshots in tests/tour-shots/)
npm run test:emulator   # on the Firebase emulators (needs Java 21, and Chromium for the second half): the
                        # Firestore rules and the save and sync code, then two tablets syncing Estúdio projects,
                        # signing up and staying signed in, a save whose reply is lost, and a lesson result
                        # retried after it could not be saved
npm run test:all        # everything above but lint
```

Each suite also runs on its own from `tests/`: `npm run test:units`, `test:content`, `test:studio`,
`test:tour`, `test:rules` and `test:sync`.

All of them run on every push and pull request (`.github/workflows/test.yml`).
The browser tests load the npm build of the Firebase version `js/firebase.js` names (byte for byte what
gstatic serves), and a unit test fails if the two versions drift apart, so upgrade them together.
`TOUR_URL=https://<branch>.encode-2db.pages.dev npm run test:tour` walks a published preview instead, with a
stand-in account kept in the browser.

### Content-Security-Policy

`_headers` gives every page a strict policy, and replaces it on the pages that need more: `/` and
`/dashboard` run Python (Skulpt needs `'unsafe-eval'`), and `/lesson` and `/estudio` also show student
HTML and CSS in `srcdoc` frames, which inherit the page's policy.

- `tests/csp.test.mjs` (in `test:units`) checks that each page gets the strict policy plus exactly what it
  needs, and that the hashes match the inline theme script and the Estúdio's preview script. Changing
  either script means updating its hash in `_headers`; the test prints the new one.
- The browser tests serve the site with the headers from `_headers` (`tests/site-server.mjs`) and fail on
  any violation, including inside preview frames.
- To change the policy safely, roll it out as `Content-Security-Policy-Report-Only` first. The browser tests
  pass with `CSP_MODE=enforce`, which sends it enforced; then check a preview deployment the same way, and
  switch the header name.
- `node check-headers.mjs https://<branch>.encode-2db.pages.dev` checks a deployment: every page at its
  extensionless and `.html` address, redirects followed, against `_headers`.

## Deploying

- **Site:** Cloudflare Pages publishes every push to `main`. `_headers` sets caching and security headers.
- **Firestore rules:** `.github/workflows/deploy.yml` tests and publishes them when they change, or
  when run by hand from **Actions** on `main`. It holds no key: GitHub gives the job a short-lived
  token, which Google exchanges for the service account `rules-deploy` (*Firebase Rules Admin* and
  *Service Usage Consumer* only). Google accepts the token only from this repository (by its numeric
  id), its `main` branch and that workflow file. `infra/workload-identity.sh`, run once in Cloud Shell,
  sets this up and can be run again safely.

## Estúdio Web

Students build a small website or Python program: folders, `.html`, `.css` and `.py` files, and
images, either from a bundled set (`js/studio-images.js`) or brought from the device with the upload button in
**Arquivos** (or dropped on it), where a picture that does not fit in the project's room is redrawn smaller.
Arquivos shows how much of the 200 KB is used. Each project is saved in `localStorage` under the
signed-in student (`encoder-studio:{uid}:project:{id}`), so students sharing a tablet each see their
own. If the device refuses a save (storage full or turned off), the student stays on the site with
**Tentar novamente** and **Baixar ZIP**, and the browser asks before the tab closes. The preview is a
sandboxed `iframe`: project stylesheets are put inline (keeping their `media`), images point at their
bundled files or carry their own data, and links between pages switch the page shown. Paths resolve as on a real server, so a
page in `paginas/` uses `../css/style.css` both in the preview and in the downloaded site. Only the
preview's own small script may run there; students' scripts are blocked by its Content-Security-Policy.
**Baixar** downloads the project as a ZIP.

Opening a `.py` file turns the result pane into a console, and **Executar** runs that file with the
same Skulpt runner as the lessons (`js/python.js`), including `input()` and the time limit. A file can
`import` the project's other `.py` files beside it, and each run imports them fresh, so an edit shows
up on the next run. Project code runs exactly as written (`normalize: false`), the same text that is
in the ZIP. Skulpt follows Python 3.7: what the aulas teach prints the same as on a computer, while newer
syntax (`match`/`case`, `:=`, `f"{x=}"`) gets a message saying so instead of a generic syntax error.

### Saving to the account

Every change is saved on the device first; about two seconds after the student stops typing (and when
Estúdio opens or the connection comes back) it is sent to `users/{uid}/projects/{id}`, so the site
opens on any device. The status line says "Salvo neste aparelho" until the account has it, then
"Salvo na sua conta". `js/studio-sync.js` does the work; it has no Firebase imports, so
`tests/studio-sync.test.mjs` runs it on the emulator with two simulated tablets.

- **Revisions.** A project starts at revision 1 and every save adds exactly one, in a transaction
  that only writes if the account still has the revision this device started from. The rules enforce
  both.
- **Conflicts.** If another device saved first, the project keeps that version, and the edits made
  here become a new project, "Nome (cópia de conflito)". Bit says so, and if the student had the
  project open, the copy opens with their latest text.
- **Retries.** Before sending, the device records the save as an attempt with its own id and the
  version it sends; the account keeps the ids of its last ten saves. After a lost reply, the device
  finds its attempt there and knows exactly which version landed, so nothing is sent twice and a
  conflict makes one copy however often it is retried. Typing during a save stays waiting for the
  next one.
- **Deleting.** A deleted project becomes a tombstone, so other devices drop their copy; its id is
  never used again. Edits made elsewhere to a project deleted meanwhile become a conflict copy. A
  delete queued offline on a project that changed elsewhere does not delete the newer version: Bit
  says so, and the student can delete it again. A delete is done only when the account holds the
  tombstone: an earlier save that landed without a reply does not count, and the size limit never
  holds a delete back.
- **Size.** Estúdio keeps a project in the account up to 200 KB. The rules cap the number of files,
  not the bytes, so this limit is Estúdio's own: a bigger project stays editable and downloadable on
  the device, and Bit explains why it is not in the account.

Projects saved by earlier versions of Estúdio are sent to the account the first time it opens.

### Bit's help

Bit checks the project as the student types and shows what it found in a panel (tap Bit or the
**Bit** button). Every finding names the file and line, and a tap opens the code there. Bit never
changes code by itself: a fix is a button the student chooses, applied as one edit that **Desfazer**
undoes. `js/studio-checks.js` gathers:

- links to a stylesheet, image or page that is not where the link says (`studio-links.js`). When one
  file with that name exists elsewhere, **Corrigir caminho** rewrites the link relative to the file
  that has it; when there are several, the student picks one;
- a page with no CSS in a project that has some, as an offer ("Quer ligar css/style.css a esta
  página?"), since a page may use inline styles or none;
- CSS the browser does not recognize, through `CSS.supports()`, with a fix for a misspelled property,
  a Portuguese color name or a number without a unit; and syntax errors found by the editor's parser;
- HTML tags closed with another name, or never closed;
- the error of the last Python run, in the file and line where it happened (even in an imported
  file), marked as possibly fixed once the code changes.

Questions typed to Bit (`studio-bit.js`) are answered from the lessons and the project: a direct question about a word
("O que é margin?") comes first, from the lessons' word cards; a question about something not working
("Por que minha página está sem cor?") leads with what Bit found on that topic, or says it found
nothing and suggests the closest lesson; "Como faço…?" is matched to the lesson word that does it.

### What Bit counts

To see how often Bit fails to help, and on which topics, Estúdio keeps anonymous weekly counts
(`js/studio-stats.js`). The topic is read from the question's own words on the device (`html`,
`css`, `python`, `files` for links between files, or `unknown` when the wording gives no clue), so
a question Bit could not answer still has one. Each question adds one to:

- `topic_<topic>`: every question, the denominator;
- `source_<source>`: where the answer came from (`vocabulary`, `lesson`, `finding` or `fallback`);
- `fallback_<topic>`: questions Bit could not answer, so a week can say "Bit fell back on 8 of 40
  `files` questions".

Under each answer, **Ajudou** adds one to `helped_<topic>`; **Não ajudou** adds one to
`notHelped_<topic>` and to `notHelpedSource_<source>` (say, a lesson link that did not help). No tap
counts nothing: silence says neither yes nor no, so read the votes apart from the totals.

The counts wait on the device as numbers and are added to `bitStats/{week}` (an ISO week, like
`2026-W49`), at most 50 per counter in one write, by one sender at a time. Nothing else is kept: not
the question, code, file names, the student's id or the time. The rules allow only those counter
names, only growing, and nobody can read them from the site; read them in the Firebase console.
Firestore's Data Access audit logs, which would record who wrote, are off by default; keep them off
for this collection. The counts are approximate: a tab that closes right after a send, before it
forgets what it sent, sends it again the next time (and a device that cannot note what it sent stops
after that one send). Weeks from before the topic counters may hold other names; they are left as
they are. For trends, start from 2026-W50, the first full week of the current counters: the week
before mixes two ways of counting topics, and `fallback_*` only started during it.

The editor is CodeMirror 6, bundled into one file that only `estudio.html` loads. To rebuild it
after changing `tools/codemirror/package.json` or `entry.js`:

```sh
cd tools/codemirror
npm ci
npm run build    # writes vendor/codemirror-<hash>/ and points js/codemirror.js at it
```

The folder is named after a hash of the bundle, because `/vendor/*` is cached for a year: a changed
bundle always gets a new path. Estúdio and its tests import it through `js/codemirror.js`, which the
build writes. The bundle leaves out the JavaScript grammar (`no-javascript.js`): Estúdio never runs
students' JavaScript.

## How progress is saved

A finished lesson is first stored in `localStorage` under its own id, and only then is the lesson
in progress cleared, so leaving the page at any moment loses nothing. It is then sent in one
Firestore transaction, so two tabs or devices cannot overwrite each other. The same transaction
writes a receipt to `users/{uid}/results/{id}`, so a result sent twice (say, the tab closed right
after the server saved it) counts once. Anything not sent yet goes out the next time any page loads.
The daily chest is opened in a transaction too, so it pays once a day even with two tabs open.
If progress cannot be loaded, the page shows a retry screen rather than an empty account, so
nothing is ever saved on top of missing data. A lesson in progress is kept in `sessionStorage`
under the student's id, so reloading the page continues where they stopped.
