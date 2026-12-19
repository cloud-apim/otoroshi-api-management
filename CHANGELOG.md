# Changelog

The notes of each release: the section of a version is the body of its GitHub release
(`.github/workflows/release.yaml`).

## 0.6.0 — beta

On Otoroshi 18.3: the portal for the people who join it — accounts verified, teams with owners and invitations,
access asked for, joining and plans validated in steps —, the consumers told before it counts, the workspace and what
it composes as documents, and an installation simpler to run: one database for both, the metrics pushed over OTLP,
the Helm chart published.

### What it needs

- **[Otoroshi 18.3.0](https://github.com/MAIF/otoroshi/releases/tag/v18.3.0)** or later and an admin
  key with every right: it keeps the rate limit and the quotas of a subscription of its own on its keys,
  removes from a key the metadata its subscription no longer has, counts a rate limit that changes with its
  new window, places the keys of a subscription in its location, strips a context path and adopts routes.
  The setup refuses an older gateway.
- **PostgreSQL 14** or later, two databases.
- Its extensions, optional: the releases built for Otoroshi 18.3 — the **[Threat Protection
  Suite 1.3.0](https://github.com/cloud-apim/otoroshi-waf-extension/releases/tag/1.3.0)**, the **[LLM
  extension 0.0.93](https://github.com/cloud-apim/otoroshi-llm-extension/releases/tag/0.0.93)**, the
  **[Event Brokers extension 1.3.0](https://github.com/cloud-apim/otoroshi-event-brokers-extension/releases/tag/1.3.0)**:
  they count the quotas of tool calls and of events, of a plan and of a subscription, and keep a key to the
  tools of an MCP server its plan names. The releases built for 18.2 (1.2.0, 0.0.92, 1.2.0) start on it,
  without these.

### What changes

- **The email of a sign-up verified before the account exists** (#13). Signing up on a portal made
  the account at once, under the email typed, and the product trusts that email: the visibility
  restricted to `user:<email>`, the invitations to a team of the portal. Whoever signed up first with
  someone's address saw the APIs restricted to them and joined the teams that invited them, with their
  keys. A sign-up now sends a link to the address — valid 24 hours, once —, and the account is made,
  signed in and joins the portal when it is opened; nothing is reserved meanwhile, and the portal
  answers the same whether the address has an account or not (that one is told so by email).
- **A forgotten password reset by a link** (#14), on the sign-in pages of the portal and of the
  console: valid 30 minutes, once; the new password ends every session of the person. An account of
  an identity provider or of Otoroshi gets no password this way.
- **The failed sign-ins slowed down** (#15), on the account and on the caller — a delay that doubles
  past 5 failures on an account, or 30 from one address, up to 15 minutes, answered `429` with
  `Retry-After` —, never a lock-out; the sign-ups and the reset requests too. Audited, and counted in
  `apim_signins_total`.
- **The emails kept, and read in Global settings › Email** (#12): what every email says — sealed,
  kept 7 days —, opened from the list by an installation administrator, its links clickable, the read
  in the audit trail (`email.read`); `GET /api/settings/email/deliveries/<id>`, `otoroshi-apim email
  show <id>`. Without a transport, the emails are **kept** there instead of being sent: a proof of
  concept without SMTP signs people up, an administrator handing them their link.
- **The teams of the portal: owners, invitations accepted, members removed, teams left** (#17). Any
  member added a person to a team, without them agreeing; nobody removed a member nor left a team on
  the portal; every member saw every secret. A team now has **owners**, who invite, remove, choose the
  roles and **who sees the secrets** of its applications — every member, or its owners only —, and
  **members**, who use its applications. An **invitation** is accepted or declined by the person it
  names, in **Teams**: a user of the portal is notified, anyone else gets an email — a link to sign up
  for an address without an account —; it lasts 7 days, and lets its person into a portal that holds
  its new members for approval. An owner **removes** a member, and may make anew the secrets they saw;
  anyone **leaves**; a team keeps an owner, and left by everyone it is closed — its applications
  deleted, their subscriptions closed, their keys revoked. A member who does not see the secrets still
  calls through the portal. The administrators of the workspace do the same in **Developer portal ›
  Users › Teams**, the admin API and the CLI (`otoroshi-apim teams …`); audited, and in the export of a
  workspace.
- **An application moved to another team, with its keys** (#20). An application never changed team: a
  developer who tried an API from their personal team, then joined the team of their company, had to
  subscribe again and get new keys. It now moves to another team of its side, its subscriptions, their
  history, their usage and their keys unchanged — on the portal by an owner of the team it leaves, to
  another of their teams; in the console by an administrator, or a producer member of both teams; the
  admin API (`POST …/applications/<app>/move`) and the CLI (`otoroshi-apim applications move`). Refused to
  a team of the other side, to a team that has an application of that name, for an application a source
  declares, and while a paid subscription is under way — its payer is the account of its team at the
  payment provider. Both teams told (`application.move`), audited, sent to the webhooks.
- **A subscription named by its consumer** (#23) — *Production key*, *CI* —, when subscribing or later,
  shown beside its plan on the portal and in the console; `PUT …/subscriptions/<id>/name`,
  `otoroshi-apim subscriptions name`.
- **A subscription suspended by its consumer** (#23): any member of the team of its application suspends
  it on the portal — its keys disabled at once, for a key they fear leaked or a client to stop — and
  resumes it, without closing it; never what the team of the API or a missing payment suspended. A payment
  goes on meanwhile, as the portal says.
- **The sessions of a person, listed and ended** (#23): where they are signed in — the console, the
  portals —, from where, with what, since when, last used, in **Global settings › Accounts**; one ended,
  or all of them. `GET /api/users/<id>/sessions`, `otoroshi-apim users sessions|sign-out`; reading them
  and ending them audited.
- **A portal under maintenance** (#23), from **Developer portal › Settings › Maintenance**: its message
  to its visitors, in their language; its consumers do not sign in, nobody signs up, its administrators
  use it as before. The APIs are not touched. `PUT …/portal/maintenance`, `otoroshi-apim portal
  maintenance`; audited.
- **Metadata computed on the keys** (#22): a field of the subscriptions whose value is an expression —
  `${team.name}`, `${user.email}`, `cc-${application.metadata.cost_center}`, `${plan.metadata.tier}` — reading
  the application, its team, the person who asked, the API, the plan; on the keys when the subscription
  becomes effective, and again when what it reads changes, the console saying how many keys follow first
  (`?dry_run=true` on an application, a team, the metadata of a member, an API). The backend reads the name of
  the team of its caller in the metadata of its key; an email lands there only when a field says so.
- **Notifications and emails in the language of their reader** (#19): a notification is kept as its kind
  and its values, and written in the language of the person who reads it — the last one they used, on the
  portal or in the console, the default one of the portal otherwise —, its email too, and those of the
  accounts. Every kind in English and in French.
- **The emails of a portal set in its design** (#19), **Developer portal › Emails**: each email in the
  layout of the portal — the logo and the accent of its theme, a footer of its own —, and, kind by kind and
  language by language, a subject and a text in Markdoc with the values of the kind as variables; a
  preview with sample values; back to the text of the product. Published with the design, carried by
  `portal.yaml`. The emails to the producers stay the product's.
- **Asking for access to an API or a plan listed on request** (#18). An API was public, for the members,
  or restricted by tags: a partner had to be known — tagged — before seeing it. A visibility of more,
  **listed, open on request** (`semi_public`, as Otoroshi names it), for an API and for a plan: in the
  catalogue for anyone, subscribing needs the access. A member asks for it on behalf of one of their teams,
  with a message; the team of the API accepts — the team has the access, its applications subscribe — or
  rejects with the reason, in **Subscriptions › Requests for access**. The access is of the team that
  obtained it, kept on the API, at once, without a new version; given directly and taken back from the
  settings of the API; kept by a new version. A plan out of self-service is **asked for** too, for an
  application: accepted, its subscription is granted. Told both ways, in the console and on the portal;
  the admin API (`…/access-requests`, `…/apis/<api>/access`), the CLI (`otoroshi-apim access …`); audited,
  sent to the webhooks, in the export of a workspace. Nothing reaches the gateway.
- **The LLM of the chat set on each MCP server** (#25), no longer on the portal: on the API, **Portal ›
  Testers › LLM of the chat** — its base url, its model, its key, sealed —, applied at once, kept by a new
  version, carried by the export of a workspace; `GET PUT …/apis/<api>/testers`, `otoroshi-apim apis
  testers`. Two servers of a portal may talk to two different models.
- **A test key of an API, to try it before subscribing** (#21). The testers of the portal needed a
  subscription — sign up, make an application, subscribe, wait for a review —, before a first call. The
  team of an API now gives it a test key, in **Portal › Testers**: made on a plan in one click — the
  application of the API kept for it subscribed, its request form filled, the testers referencing the
  subscription, closed when the key is replaced or removed —, or a key from elsewhere given by hand; never
  shown; every tester offers it — the reference,
  the composer, the tries of an MCP server and an event broker, the chat —, the portal adding it to the
  requests. For anyone who sees the API, visitors without an account too, or for the people signed in only.
  Its limits are the key's, shared: beyond them the gateway refuses, and the portal invites to subscribe.
  `GET PUT …/apis/<api>/testers` (`test_key`), `otoroshi-apim apis testers`; audited.
- **A consumer leaves a portal, or deletes their account** (#24), from **My account** on the portal. Only an
  installation administrator deleted a person. An account being global, the person leaves this portal —
  their personal applications and subscriptions closed, their keys revoked, a payment cancelled; their teams
  left, closed when nobody else is in, taken over by their oldest member when they were their last owner —,
  and the account goes with its last membership. A member of a console keeps their account. What goes is
  listed first, the password asked again; audited (`user.leave`, `user.delete`). An administrator deleting a
  person now hands their teams over the same way, instead of leaving them without an owner.
- **The validation of a plan in ordered steps** (#16). A plan was validated in one step, at once or by its
  team. It may now be validated **in steps**, between its form and its payment, in the order chosen: **the
  review of the team** (which may give limits, metadata on the keys, a name as it accepts), **an external
  validator by email** (one or several addresses, one of them or all of them; a signed link, once, until it
  expires, to a page of the portal — no account), **a third-party system over HTTP** (a **decision
  endpoint** of the workspace, called signed as the webhooks, again until the deadline of the step; it
  answers at once or later through a signed url, and may give metadata, limits, a name). A request keeps the
  steps of the snapshot it was made on and expires after the days of its plan; it shows where it stands, to
  its consumer and its producers; a producer runs a failed step again or decides in its place. Every step
  audited, so sent to the webhooks; `…/decision-endpoints`, `…/subscriptions/<id>/step/retry`,
  `otoroshi-apim decision-endpoints …`, `otoroshi-apim subscriptions steps|retry-step`; the decision
  endpoints in the export of a workspace.
- **The request examples of the API reference readable again**, in the light theme of the portal: Scalar
  draws them in a dark card, which a style of the portal painted white — the URL and the headers of the
  example all but invisible.
- **The team of an API: changed, or handed over and accepted; every version with it.** A producer changes the
  team of an API to one of their own teams only, an administrator to any — and taking its team away is the
  administrators' only, every producer editing an API of no team. To give it to a team one is not in, one
  **hands it over**: the owners of that team accept or decline it from the page of the API, which stays
  where it is meanwhile (`POST …/apis/<api>/transfer`, `…/transfer/{accept,decline}`, `otoroshi-apim apis
  transfer`). The versions of an API keep one team: a change takes them all, a new version takes theirs.
  What the team answers for now goes with the API: the conversations about it and about its subscriptions
  — they stayed with the team it had when they were opened, the team that took it never saw them —, and the
  application of its test key. Both teams are told (`api.move`, `api.transfer.request`,
  `api.transfer.decline`, by email when the workspace sends them), the audit trail records it.
  `otoroshi-apim apis team <ws> <api> <team> | --none` changes it from the command line.
- **The product on video**, in the documentation: the tutorial filmed and captioned, end to end — an API
  exposed from the console, subscribed to on the portal, called through the gateway, its traffic seen from
  both sides —, and a teaser of 30 seconds — the console, the portal, the AI APIs, the MCP servers and the
  event channels. Made again by `mise run video:tutorial` and `mise run video:teaser` (`scripts/video/`).
- **The workspace selector, for many workspaces**: its list scrolls inside a menu no taller than
  the window, a search above it past eight workspaces — by name or slug, the arrows and Enter —, and
  **New workspace** below it, always in reach.
- **Two portals, as far as the design goes** (`examples/portals`): Bramble & Bay, a marketplace of farms, themed
  — its fonts, its illustration, each block of its home styled, an icon for each API —, and Kosmora, a company of
  Earth observation, written as templates — classes on the elements of its templates, a template of an API that
  varies with each, a script drawing its stars. Their APIs, designs, images and fonts are in the repository, loaded
  by `mise run demo:portals` (and `mise run demo`); documentation › *Two portals, as far as the design goes*, which
  also says where a design stops. The design of a portal documents what its templates keep of Markdoc: classes and
  ids, conditions, functions, variables as attributes.
- **More for the style sheet of a portal to hold on to**: a block of the home of a themed portal may be named
  (`name`, reached as `[data-block=<name>]`, every block as `[data-kind=<kind>]`); the card of an API, the head and
  the body of its page carry its slug (`[data-api=<slug>]`), the card of a plan its id (`[data-plan=<id>]`); every tag
  of a template takes a class and an id (`{% columns .hero %}`, `{% callout .note #intro %}`), and a new tag,
  `{% section full=true %}`, makes a part of the page to style as one — as wide as the window, its content as wide as
  the page. Console: the name of a block beside it, in Developer portal › Home.
- **The assets named in the style sheet of a portal are found**: `url(assets/…)` and `@import "assets/…"` were read
  from the url of the page, and a font or an image of the design never loaded; they are the urls the portal serves
  them at.
- **An API has an image of its own**, on its card in the catalogue and at the head of its page: an image uploaded
  (png, jpg, gif, webp, avif or svg, 1 MB at most), kept with the files of the portal, or an https url; without one,
  the first letter of its name. Console: API › Settings › Image; its document: `image: { file: … }`, inlined by the
  CLI and the remote catalogs, or an url.
- **The name and the description of an API by language**: a text, or a text per language
  (`name: { en: Orders, fr: Commandes }`), one text alone being the text of every language. The portal shows them
  in the language of the reader — the catalogue, the page of the API and its templates, the subscriptions of the
  applications, the usage, the messages —; the console, the gateway, the search and the emails keep the reference,
  the text of the default language of the portal. Both are published with the version, carried by the document of
  the API, its Kubernetes resource, the export of the workspace and a new version, and never reach the gateway.
- **A price on quote**: beside free and paid, a plan priced with each consumer outside the product
  (`pricing: { kind: quote, label: { en: From €1,900 / month } }`). The payment provider never bills it, and its
  subscriptions are always reviewed, by hand or in steps — an automatic validation is refused at publication. The
  portal shows its label in the language of the reader, or *Custom pricing*, where it showed *Free*.
- **The header and the footer of a portal, set by its design** (themed, templates): the logo alone or with the
  title; a text of its own in the footer, Markdown per language, instead of the © line; in the mode templates, the
  footer written as a template (`templates.footer`, `{% $year %}`); and *Powered by* shown or not
  (`footer.poweredBy`). Console: Developer portal › Navigation, › Templates.
- **Consumers told before it counts**: a key about to expire (the days its plan names before the end of a key with a
  validity, 7 and 1 by default), the secret of a key rotating (when the gateway made the next one — given to the
  consumer beside the current one, on the portal and in the console — and the day before the current one stops; the
  new one kept once the gateway replaced it), a quota or a budget nearly spent (the daily and monthly quotas of calls
  as the gateway counts them, the AI budget, the quotas of tool calls and of events, at the shares its plan names —
  80 and 100 % by default —, once a window). On the portal or in the console and by email (kinds
  `credential.expiring`, `credential.rotating`, `subscription.quota`), and an event of the workspace for its webhooks.
  The plan: **Tell before a key expires**, **Tell as a quota is spent** (`auth.config.keyReminders`,
  `usageWarnings`). Fixed meanwhile: after an automatic rotation, the portal showed the secret that no longer worked.
- **Policy groups, shared resources and dictionaries as declarative documents**: kinds `PolicyGroup`,
  `SharedResource` and `Dictionary`, applied before the APIs that pin them (`otoroshi-apim apply`, the admin API, remote
  catalogs) and written by `otoroshi-apim documents`, **Export** on their page in the console and
  `GET …/policy-groups/<pg>/document` (and the same for a resource, a dictionary). A document carries the published
  versions by number: applied, those the installation lacks are added with their number — an API pinning version 3
  finds it wherever it is applied —, and one it has with another content is refused; `--publish` publishes a changed
  draft. The secrets stay out of them (`{ $secret: omitted }`): applied, a secret left out keeps the value the
  installation has. The id a document gives is kept when it is free.
- **The metrics pushed over OTLP**: given an endpoint (`APIM_METRICS_OTLP_ENDPOINT`), every instance — the
  controller too — pushes its metrics over OTLP/HTTP, in protobuf or JSON, every minute, beside the scrape: the
  same families under the same names, so the alerts and the dashboard read them as they are; the resource says
  the service, its version and the instance. Headers for the key of a backend, more attributes of the resource,
  the interval. A push that fails says what the endpoint answered; a configuration that is not right refuses
  the start. The Helm chart: `metrics.otlp` and `secrets.metricsOtlpHeaders`, the namespace in the resource.
- **The Helm chart published with each release**, on the GitHub container registry as an OCI chart at the version of
  the product: `helm install apim oci://ghcr.io/cloud-apim/charts/otoroshi-api-management --version <version>` — no
  clone needed (Helm 3.8 or later). The release checks that the chart is at the version of the product, and lints it.
- **The chat of an MCP server sends its model nothing it reasoned**: the conversation sent back kept the parts of an
  answer a model reasoned (thinking parts), and its messages reached the model as the browser wrote them. The product now sends the
  messages and the tools as chat completions take them — the tools not strict —, without reasoning fields, thinking
  parts nor reasoning settings; a model that refuses tools when asked to reason calls them.
- **A report sent by email each month**: the administrators of a workspace send a report, as they set it, to any
  address — a summary in the body, the whole report attached (.xlsx or .csv), the month before in the time zone of
  the workspace, an hour after it ends; sent at once to try it, paused, edited; each send audited, sent once across
  the instances. Console: Reports › Monthly emails; `…/report-schedules`; `otoroshi-apim reports schedules`. The email
  transports — SMTP, Mailgun, Mailjet, SendGrid — attach files.
- **The reports in a time zone**: the workspace has one (Workspace settings › General › Time zone,
  `PUT …/workspaces/<ws>` `timezone`, `otoroshi-apim workspaces timezone`, its Workspace document), and a report may ask
  for another (`timezone=`, `--timezone`, the console): its periods, its months, weeks and days are the zone's.
  Exact while the rollups are hourly; a report that reads the days the retention compacted (days of UTC) in another
  zone says it is approximate. Without a zone, UTC as before.
- **A person withdraws their request to join a portal, or changes its answers**, from **Join**: withdrawn, it is
  closed — not a refusal, they ask again whenever they want —; with new answers, checked again, the review starts
  over at its first step when a step already decided, the same steps and deadline, the administrators told
  (`DELETE`, `PUT …/front/api/join`; the console lists the withdrawn requests).
- **One PostgreSQL database for both** (#27): the application and the analytics in two schemas of one database,
  for the platforms that give one database per application. `APIM_ANALYTICS_DATABASE_URL` is optional — without
  it, the analytics go to the schema `analytics` of the application database —, and `APIM_DATABASE_SCHEMA`,
  `APIM_ANALYTICS_DATABASE_SCHEMA` say the schema each works in (its `search_path`), made at start when it is not
  there; the same database and the same schema twice is refused at start. The Helm chart (`secrets.analyticsDatabaseUrl`
  optional, `config.database.schema`, `config.database.analyticsSchema`) and the manifests follow. Nothing changes for
  an installation with two databases; documentation › Install › One database for both says how to bring one
  together.
- **Joining a portal through ordered validation steps** (#26): a portal that holds its new members for approval
  reviews them in the steps of its settings, the engine of the validation of a plan — the review of its
  administrators (the default), an external validator by email (a signed link to a page of the portal), a
  third-party system over HTTP (signed as the webhooks, replayed until its deadline, answering at once or later by a
  callback), which may give the metadata of the member as it accepts. A request keeps the steps it was made with; the
  person reads where it stands on **Join** and is told as each step accepts them; the administrators read every step,
  run one again, or decide it in its place (Developer portal › Users › Requests to join, `members retry-step`). Every
  new request expires after the days of the portal (30 by default) — expired, the person asks again at once. Console:
  Developer portal › Settings › New members › The steps of the review.
- **The workspace as a document, its announcements too**: a `Workspace` document holds its name, its description,
  the domains of its APIs, the settings of its portal and its categories (their truth), its teams of the console (made
  by name, their description written, never removed; their members stay an act of the console) and the permission of
  scripts — given only acknowledged (`acknowledge: true`) and by an administrator, never by a remote catalog. Applied
  to a workspace that does not exist, it makes it (installation administrators). Where an API stands in the catalogue
  is in its `Api` document (`spec.catalogue: { categories, featured }`), set at once; an `Announcement` document is an
  announcement of an API by its name, its subscribers told only when it says `notify: true`, once. `otoroshi-apim
  apply` takes documents of any kind from several files (`-f a.yaml -f b.yaml`) and applies them in their order of
  need; `otoroshi-apim documents <ws>` (`GET …/documents`) writes every document of a workspace, applied back
  unchanged; the remote catalogs reconcile the workspace and the announcements, and preview them. The example portals
  are loaded from documents only.
- **The emails of a portal, files of its folder**: in `portal.yaml`, the text of an email of a kind in a language —
  and the footer of their layout — may be a file beside it (`body: { file: emails/subscription.accept.fr.md }`),
  read by `portal push` and the remote catalogs; `portal pull` writes them so.
- **A style sheet among the assets of a design finds what it names**: served by its path in the version of the design
  (`/_design/files/v<n>/assets/…`, the draft through a preview link), its relative `url()` (`../fonts/brand.woff2`)
  are found as in a folder, and its `url(assets/…)` rewritten as in the style sheet of the design. They were read
  from the digest of the style sheet, and never found.
- **The small title above the hero of a themed home is the design's**: a text per language (`eyebrow`), or none
  (`eyebrow: false`); not said, the name of the workspace, as before. Console: Developer portal › Home, the hero.
- **The theme a portal opens in**, for a visitor who chose none: their system's, light or dark
  (`theme.default`, themed and templates) — written into the page served, so that a portal that opens dark is dark
  from its first paint. The switch of the header stays the visitor's. Console: Developer portal › Design › Opens in.
- **The drift detection reads the gateway a list a kind of entity**: it read each API, each derived object, each
  subscription and each key on its own, every minute — on a gateway of a few hundred APIs, past the calls one address
  may make (`perIpThrottlingQuota` of the gateway, 500 in 10 seconds by default), the gateway then refusing the
  product's other calls (`429`) until the window ended. The keys told before they expire or rotate are read in one
  list too, the quotas of the keys told as they are spent spaced (10 reads a second at most).

### Upgrades

- **The gateway first: [Otoroshi 18.3.0](https://github.com/MAIF/otoroshi/releases/tag/v18.3.0)**, then
  its extensions, to their releases built for 18.3, then the product — the setup refuses an older gateway.
  The subscriptions with a rate limit or quotas of their own, and the plans with quotas of tool calls or of
  events, are counted as they say once the gateway and its extensions run these versions.
- **A sign-up on a portal no longer signs in at once**: a link is sent to its email first. Without an
  email transport, the link is in **Global settings › Email**. A script that signed people up through
  `POST …/front/api/auth/signup` follows the link: `POST …/front/api/auth/verify` with its `token`. The
  accounts made before are taken as they are.
- **Without a transport, the notifications a workspace sends by email are kept** in Global settings ›
  Email, no longer skipped.
- **The LLM of the chat of a portal is dropped** (#25): the MCP servers have no chat until their team gives
  each one its LLM, on the API (**Portal › Testers**, `PUT …/apis/<api>/testers`, `otoroshi-apim apis
  testers`). `portal.playground` is no longer read nor kept on a workspace.
- **On the portal, adding a person to a team invites them**: `POST …/front/api/teams/<team>/members`
  makes an invitation, accepted with `POST …/front/api/teams/invitations/<id>/accept`. The teams made
  before keep their members, every member seeing the secrets as before; their makers are their owners.
- A migration of the database: the content of the emails, the links of the accounts, the failed
  sign-ins; who sees the secrets of a team, the invitations to the teams of the portal; the name of a
  subscription; where a session was opened, from where, when it was last used (the sessions opened
  before say none of it); the expression of a field computed; the language of a person, the values of a
  notification; the teams that obtained the access to an API and the requests for access; the testers of
  an API; when a member joined a team (the members of before joined at the upgrade); the steps of a
  request, the decision endpoints and the links of the validators; the hand-overs of the APIs; the
  conversations left with the former team of their API given to its team; the image of an API, its name and its
  description by language; the name of an announcement; the steps of a request to join a portal, and the links of
  its validators; the time zone of a workspace, the monthly emails of its reports; what the consumers of a
  subscription were told of its keys and of its quotas, the next secret of a key that rotates.
- **A request to join a portal now expires** after the days of the portal (30 by default; Settings › New members),
  the review of its administrators included; the requests waiting at the upgrade keep no deadline. Accepting or
  rejecting a request in steps (`POST …/membership-requests/<id>/accept|reject`) decides the step it waits at: the
  request answers still `pending` while a step follows.
- **The consumers are told before it counts, from the upgrade on**: every plan warns at 80 and 100 % of its quotas
  and budgets, and the plans whose keys expire 7 and 1 days before — by email too when the workspace sends these
  kinds (`credential.expiring`, `credential.rotating`, `subscription.quota`). Empty the shares of a plan (**Tell as a
  quota is spent**) to keep its consumers from being told.
- **`POST …/apply` answers a line a document, its `kind` said** (`Api`, `Workspace`, `Dictionary`, `SharedResource`,
  `PolicyGroup`, `Announcement`, `Portal`), the
  lines of the APIs as before. The preview of a remote catalog counts as ignored only the documents of a kind it does
  not take.
- **The CRD `Api` takes a name and a description by language and an image** (`spec.name`, `spec.description`,
  `spec.image`): apply it again (`deploy/kubernetes/crds/apis.yaml`, or the chart) before writing them in a
  resource.
- **The versions of an API keep one team**: at the upgrade, the versions of an API that had different teams
  take the team of the most recent one — audited (`api.move`, by `system`). A version created with another
  team than the others is refused.
- **A producer no longer gives an API to a team they are not in, nor to none** (`403`): they hand it over
  (`POST …/apis/<api>/transfer`), or an administrator changes it. In the console, the owning team is no
  longer saved with the draft: **Settings › Owning team** changes it at once.
- **The custom resource `Api` takes `visibility: semi_public`**: apply its definition again — `kubectl
  apply -f deploy/helm/otoroshi-api-management/crds/` (Helm does not update a CRD it installed), or with
  `deploy/kubernetes`.
- **A request waiting for the review of its team before the upgrade** waits as before; a request made after
  on a plan to review expires after the days of its plan (30 by default).
- **The emails of a portal take its layout**: its logo, its accent colour, its name — the title of its
  published design, the name of the workspace before any.
- **The titles of the notifications write their dates in words** (`22 January 2027`), in the language of
  their reader; the ones made before keep theirs.

## 0.5.0 — beta

Calling an API and trying it, made simpler: the API key of an apikey plan, one value to call with;
the reference of the portal tried with one's own subscription; an API designed from its OpenAPI
specification.

### What it needs

- **[Otoroshi 18.1](https://github.com/MAIF/otoroshi/releases/tag/v18.1.0)** or later and an admin
  key with every right, as for 0.4.0.
- **PostgreSQL 14** or later, two databases.
- Its extensions, optional: the **Threat Protection Suite 1.1.0** and the **LLM extension 0.0.91**
  or later.
- Optional: an email transport, a Prometheus; to link the entities of the gateway, the address of its
  backoffice (`OTOROSHI_BACKOFFICE_URL`).

### What changes

- **The API key of an apikey plan, one value to call with** (#9): the bearer of the key as Otoroshi
  makes it, sent as `Authorization: Bearer <API key>`. The portal shows it first — when subscribing,
  in **My apps** —, its example calls use it, the client id and secret folded below; the console
  shows it beside them, the admin API returns it (`bearer`), and the `Secret` of a Kubernetes
  `Subscription` carries it (`bearer`). The key of an application shared by its subscriptions has
  one, the same on every API. A new secret makes a new key. The `oauth2-local` plans keep the client
  id and secret.
- **The reference of the portal tried with a subscription** (#10): above the reference of an API,
  **Try it with** one of the consumer's subscriptions to it — the API key of an `apikey` plan, the
  client id and secret of an `oauth2-local` plan fill the authentication of every request of the
  reference, which goes through the gateway, its plan and its quotas. The document the portal serves
  declares the schemes of the gateway for the plans its reader sees, beside the requirements written
  in it; the specification of the draft is unchanged.
- **An API designed from its OpenAPI specification** (#11): **API › Design › Resources › From an
  OpenAPI…** — the specification at an url the product fetches, a local file or the draft's; the
  domain and the context path; the backend, the first server of the specification by default. A
  resource per path — its methods, matched exactly, its parameters named segments, any other path
  refused by the gateway —, the paths chosen, or one resource for the whole API; in place of the
  resources of the draft or added to them. Before anything is written: the backend, the resources,
  what goes, and a call with the request the backend receives for it — the context path forwarded
  to it said. The specification becomes the OpenAPI of the API. The admin API
  (`POST …/apis/<api>/design/openapi`, `?dry_run=true`), `otoroshi-apim apis from-openapi`.

### Known limitations

- **REST APIs only.** The other types — event-driven, MCP, AI, then GraphQL and gRPC — come next.
- **The Threat Protection Suite** has four gaps open
  ([waf#60 to #63](https://github.com/cloud-apim/otoroshi-waf-extension/issues)): the known
  limitations of the documentation say what the product does meanwhile.
- The accessibility of the console and the portal has not been audited.

### Upgrades

From 0.4.0: the new executable or image — no migration of the database.

- **The consumers of an apikey plan keep calling as they do**: the client id and the secret, as HTTP
  basic authentication, are still accepted by the gateway; the API key is one more way, shown first.
- **On Kubernetes, the `Secret` of each active `Subscription` on an apikey plan is written once again**
  by the controller, with its new key `bearer` — in the audit trail (`credential.export`). A workload
  mounting it is not restarted by it.
- **The OpenAPI document of the portal declares the schemes of the gateway** (`gateway-api-key`,
  `gateway-client-credentials`, `gateway-token`) beside its own; the specification of the draft is
  unchanged.

## 0.4.0 — beta

The entities of the gateway a workspace references from its flows and its plans, and the ones it
makes of its own; the metadata of the subscriptions by API and by plan, on their keys; the export of
a workspace, the whole workspace; the gateway finished to connect, said in the console, and set up at
start.

### What it needs

- **[Otoroshi 18.1](https://github.com/MAIF/otoroshi/releases/tag/v18.1.0)** or later and an admin
  key with every right, as for 0.3.0.
- **PostgreSQL 14** or later, two databases.
- Its extensions, optional: the **Threat Protection Suite 1.1.0** and the **LLM extension 0.0.91**
  or later.
- Optional: an email transport, a Prometheus; to link the entities of the gateway, the address of its
  backoffice (`OTOROSHI_BACKOFFICE_URL`).

### What changes

- **The entities of the gateway a workspace may reference from its flows** (#7): many plugins work
  with another entity of the gateway — the `Authentication` plugin an auth module, others a
  certificate, a workflow, an AI provider, a threat policy. A workspace administrator makes them
  usable kind by kind (**Workspace settings › Gateway entities**), an installation administrator for
  every workspace (**Global settings › Gateway entities**); the forms of the plugins offer them by
  name, filtered as each plugin asks, instead of an id to type; a flow — or a policy group — that
  references another one, or an entity the gateway no longer has, is not published. The kinds come
  from the gateway (`GET /apis/entities`), its extensions included; the older endpoints of the forms
  by a list of correspondences. The plugins of the core whose description does not name their
  references — `Authentication`, the JWE and Izanami plugins, the Otoroshi challenge… — are completed
  by the product, nested fields included, from the forms of the backoffice of Otoroshi
  (`bun scripts/known-references.js ../otoroshi` keeps the list in step). The admin API
  (`…/gateway-entities`, `/api/gateway/entities`), `otoroshi-apim gateway-entities`, the export of a
  workspace. Upgrading: the entities the drafts of a workspace — its APIs, its policy groups — already
  reference are made usable there at the first start, once the gateway answers (a task of the queue),
  so that they go on being published. Two migrations of the database.
- **Shared entities**: a workspace has entities of the gateway of its own without going to Otoroshi —
  **APIs › Shared resources › New shared entity**: any kind the gateway declares, its extensions
  included, written in YAML or JSON from the template of the gateway; a published version is written
  to the gateway at once, under the id of the resource, marked as the product's; usable by the plugins
  and the plans of its workspace, and of no other; its page says what references it and what the
  gateway holds; deleted, once nothing references it, from the gateway with it. The kinds the product
  makes itself (APIs, routes, keys, backends, remote catalogs…) and those that administer the gateway
  (admins, tenants, the global configuration, data exporters, scripts…) are never created; the
  administrators of a workspace exclude more (**Workspace settings › Gateway entities › Kinds of shared
  entities**), and decide whether shared resources are created at all (**Workspace settings › General ›
  Shared resources**, allowed by default; off, the ones it has keep working). The authorization server
  keeps its form and its pinned versions. Admin API, `otoroshi-apim
  shared-resources kinds|exclude|include|template|create|get|put|publish|project|delete`. A migration of
  the database.
- **The plans pick what they reference among the usable entities**: the JWT verifier of a `jwt` plan,
  the auth module of an `oauth2-remote` plan, the key pair of an `oauth2-local` plan — the ones made
  usable in the workspace, its shared entities —, a reference to another one an error of the draft;
  an `mtls` plan also trusts CAs the gateway has already, referenced (`trustedCaRefs`). An API adopted
  from the gateway makes usable in its workspace the entities it references there.
- **The metadata of the subscriptions, by API and by plan, and on their keys**: an API declares fields
  for the subscriptions of all its plans, a plan for its own — beside the workspace's, a field of the
  same key taking the place of the one above —, in the draft: published, deployed and exported with
  the API (**API › Design › Plans › Subscription metadata**, the tab **Subscription metadata** of a
  plan). A field, the workspace's too, may write its value in hard — every subscription has it,
  nobody gives it — and give it a name on the key: its value lands in the metadata of the
  ApiSubscription, which Otoroshi copies on the keys it mints, where the application reads it with
  the identity of its caller. The request form of the portal is the plan's. When what lands on the
  keys changes — a subscription's metadata, the fields of the workspace, a deployment —, the
  subscriptions with keys are synchronised again, their secrets unchanged, and the console says so
  before, with how many (`?dry_run=true`, `GET …/apis/<api>/keys-impact`, `keys` in the dry run of a
  deployment); a hand on the gateway is a drift. A migration of the database.
- **The export of a workspace is the whole workspace**: it carried its teams, APIs, applications and
  subscriptions only — its policy groups, shared resources and dictionaries were left out, and an API
  that pinned one could not be published again where it was imported. It now carries everything the
  workspace is made of: its settings and portal, its people by their email and their roles, teams and
  their members, metadata fields, policy groups, shared resources and dictionaries with their versions,
  announcements, reviews, credentials, conversations, requests to join, webhooks, catalogs, audit
  exporters. What the installation recorded about what happened stays in it, and so do the passwords.
  The secrets are left out (`{"$secret": "omitted"}`), or carried sealed with a passphrase
  (`POST …/export`, `otoroshi-apim export --passphrase`, `APIM_EXPORT_PASSPHRASE`). The import makes the
  accounts it lacks, without a password, deploys nothing — the shared entities and the dictionaries are
  written to the gateway, the catalogs enabled, by an explicit act after it (a dictionary has **Write it
  to the gateway** now) —, and never takes over the objects of another workspace.
- **Finish connecting the gateway**: until the product has what it needs of the gateway — it answers,
  a data exporter sends its events to the ingester, the ingester takes them —, the installation
  administrators see a banner at the top of the home and of the pages of the gateway, with what is
  missing and a link to finish it (**Gateway › Setup**); it goes away by itself. A key the product did
  not make is advised against there, never alone.
- **The setup of the gateway at start**: `APIM_SETUP_ON_START=once` — until a run leaves no part in
  error — or `always` — at every start, the setup converging —, its parts (`APIM_SETUP_PARTS`, by
  default `key,exporter`), the product as the gateway reaches it (`APIM_SETUP_PRODUCT_URL`) and an
  Otoroshi admin key for its part `key` (`APIM_SETUP_ADMIN_CLIENT_ID` / `…_SECRET`). Queued, run by
  the workers, run again while the gateway does not answer: never in the way of the start. The Helm
  chart (`setup.onStart`, `setup.parts`, `setup.productUrl` — the service of the release —,
  `setup.adminKey.existingSecret`) and the Kustomize base carry it, off by default.
- **The last push of events of the gateway**, in **Gateway › Status** and, outcome by outcome —
  stored, refused for its token, unreadable, failed to store, with the error —, in **Gateway ›
  Ingestion**: whether the gateway sends its events, and what goes wrong when it does not.
- **Where the product comes from**: the footer of a portal links *Powered by Otoroshi API Management* to
  the page of the product; the user menu of the console links to the documentation, the sign-in page
  to both.

### Fixed

- The tab bars of an API scrolled up and down, a scroll bar under their tabs: they no longer do.
- A long diff in the publication or the deployment of a snapshot made the page scroll, its buttons
  out of sight: a window holds within the screen, and there only the changes scroll.

### Known limitations

- **REST APIs only.** The other types — event-driven, MCP, AI, then GraphQL and gRPC — come next.
- **The Threat Protection Suite** has four gaps open
  ([waf#60 to #63](https://github.com/cloud-apim/otoroshi-waf-extension/issues)): the known
  limitations of the documentation say what the product does meanwhile.
- The accessibility of the console and the portal has not been audited.

### Upgrades

From 0.3.0: the new executable or image — its migrations run at start, in place: the entities of the
gateway a workspace may use, the shared entities and the settings that rule them, the values written
in hard and the names on the key of the metadata fields.

- **The references of the flows and of the plans are checked**: a plugin or a plan that references an
  entity of the gateway its workspace may not use is an error of the draft, and is not published. The
  entities the drafts of a workspace — its APIs and their plans, its policy groups — already reference
  are made usable there at the first start, once the gateway answers (a task of the queue): they go on
  being published. Look at **Workspace settings › Gateway entities** once upgraded.
- **Shared resources are allowed in every workspace**: switch them off in **Workspace settings ›
  General › Shared resources** where they should not be created.
- **The exports of a workspace made with 0.3.0 still import.** An export of 0.4.0 is read by 0.4.0
  and later.
- **The setup of the gateway at start is off**: nothing runs unless `APIM_SETUP_ON_START` — or
  `setup.onStart` in the Helm chart — asks it. On Kubernetes, upgrade the chart with the image: its new
  values change nothing unless set.

## 0.3.0 — beta

The console and the portal apart — the members of a workspace and the users of its portal, their
teams —; the domains of the APIs of a workspace; an API exported as a file, for a remote catalog or
Kubernetes; the configuration and the global settings declared by the installation, in a file, the
Helm chart or Kustomize; links to Otoroshi wherever the console shows what it projects.

### What it needs

- **[Otoroshi 18.1](https://github.com/MAIF/otoroshi/releases/tag/v18.1.0)** or later and an admin
  key with every right, as for 0.2.0.
- **PostgreSQL 14** or later, two databases.
- Its extensions, optional: the **Threat Protection Suite 1.1.0** and the **LLM extension 0.0.91**
  or later.
- Optional: an email transport, a Prometheus; to link the entities of the gateway, the address of its
  backoffice (`OTOROSHI_BACKOFFICE_URL`).

### What changes

- **A configuration file, said explicitly**: `otoroshi-apim serve --config apim.toml` — or
  `apim.env`, or `APIM_CONFIG_FILE` —, `setup` and `health` too. A `.env`, or a TOML whose keys are
  the variables or their paths (`[database] url` is `APIM_DATABASE_URL`). A variable set in the
  environment is kept; a name the product does not read refuses the start, with the one it probably
  meant. The executable no longer reads by itself a `.env` or a `bunfig.toml` found in its directory.
- **Global settings declared by the installation** — `globalSettings` in the Helm chart, a
  `settings.yaml` in a Kustomize overlay, or a file, `APIM_SETTINGS_FILE`: the email transport, the sign-in to the console, the audit exporters, the
  ingestion policy, each optional. A section declared is the installation's: read only in the
  console, *Set by the installation*, refused by the admin API, changed where declared. Marked
  `initial: true`, it is a first value: written once where the console has nothing, the console's
  after. An audit exporter the same, one by one, known by its name. A secret stays out of the values:
  `${NAME}`, a variable of the pods. A file that is not right refuses the start, saying why. A
  migration of the database.
- **The Helm chart**: `podAnnotations`, annotations on the pods of the product and of its controller,
  beside the checksums the chart sets, which they cannot override (#5); the values say how the keys
  of an existing Secret are named — `otoroshiClientId` is the key `otoroshi-client-id` (#6).
- **The console and the portal apart.** The members of a workspace — its administrators, producers
  and viewers — in **Workspace settings › Members**; the users of its portal — its consumers — in a
  tab of their own, **Developer portal › Users**, beside the requests to join the portal, counted
  beside the portal in the navigation. The earlier links lead there.
  **Global settings › Accounts**, formerly Users: an account per person, and where each reaches —
  the console of which workspaces, with which role, the portal of which —, filtered on the console or
  the portal. In the admin API, `GET …/members?side=console|portal` and `GET /users?access=console|portal`,
  each account with its `memberships`; `otoroshi-apim members list` and `users list` take
  `--console` or `--portal`.
- **The teams apart too.** A team is of the console or of the portal from its making — the personal
  team of a user of the portal, and the teams they share there, are the portal's —, and the two never
  mix: **Workspace settings › Teams** lists the console's, **Developer portal › Users › Teams** the
  portal's, read. An API is owned by a team of the console only, and the console's choices of a team
  no longer offer the personal teams of the users of the portal; an application made on the portal
  belongs to a team of the portal, one made in the console to a team of the console; a team takes the
  people of its side, and adding a person to a team no longer makes them a user of the portal
  (`GET …/teams?side=console|portal`). A migration of the database sorts the teams made before.
- **The domains of the APIs of a workspace** (**Workspace settings › General**, `api_domains`): a
  domain, or `*.example.com` for any domain under it. A new API takes a domain under the first, or one
  of them — another is refused, whatever the way it comes (console, admin API, command line, remote
  catalog, Kubernetes) —; a draft does not move to another domain; an API made before on another
  domain is not published until its domain changes. None: any domain, as before. A migration of the
  database. `otoroshi-apim workspaces domains <ws>` prints or sets them.
- **Export an API as a file** — **Export** on its page —: its declarative document, for a remote
  catalog or `otoroshi-apim apply`, or the same API as a resource Api of Kubernetes, its namespace
  chosen; copied or downloaded. Also `GET …/apis/<api>/document?format=kubernetes` and
  `otoroshi-apim apis get <ws> <api> --kubernetes`.
- **Links to Otoroshi**, wherever the console shows an entity it projects — an `Api`, its derived
  certificates, auth modules and JWT verifiers, an `ApiSubscription` and its keys, a drift report, an
  API of the gateway to adopt, what the setup made —, when the address of its backoffice is known
  (`OTOROSHI_BACKOFFICE_URL`). The banner of an API links its `Api`, under **APIs** in Otoroshi 18,
  not **Routes**.
- **The page of an API says when its dashboards have nothing to show**: no event from the gateway
  for fifteen minutes, or no call of the API yet — a call made to the backend directly is counted
  nowhere.
- **An announcement says whether it goes by email**, before and after it is published — and when it
  does not, why: the workspace sends no email to the people of its portal, or not for announcements,
  or the installation has no transport.

### Fixed

- Adding as a user of the portal a person who was a member of the console took their console, without
  a word: refused, and said why.
- Adding to a team a person of no workspace made them a user of its portal: refused — a person is
  added to the workspace first, on the side of the team.
- The executable read by itself a `.env` or a `bunfig.toml` found in the directory it started in: it
  no longer does — the configuration file is named.
- `podAnnotations:` left empty in a values file stopped the Helm chart.

### Known limitations

- **REST APIs only.** The other types — event-driven, MCP, AI, then GraphQL and gRPC — come next.
- **The Threat Protection Suite** has four gaps open
  ([waf#60 to #63](https://github.com/cloud-apim/otoroshi-waf-extension/issues)): the known
  limitations of the documentation say what the product does meanwhile.
- The accessibility of the console and the portal has not been audited.

### Upgrades

From 0.2.0: the new executable or image — its migrations run at start, in place: the side of each
team, the domains of a workspace, the audit exporters an installation declares.

- **A `.env` in the directory of the executable is no longer read by itself**: name it,
  `otoroshi-apim serve --config .env`, or `APIM_CONFIG_FILE`. The image and the chart, configured by
  the environment, change nothing.
- **The teams are sorted** between the console and the portal: a personal team, or a team of users of
  the portal alone owning no API, is the portal's; any other, the console's. Look at **Workspace
  settings › Teams** once upgraded. A user of the portal already in a team of the console stays in it;
  none is added any more.
- **On Kubernetes, upgrade the chart with the image**: it adds a `Secret` of the global settings,
  mounted in both deployments — empty unless `globalSettings` declares some. With Kustomize, apply
  the base again: it generates that `Secret`.
- `/settings/users` and the links to the requests to join under **Workspace settings › Members** lead
  to their new places — **Global settings › Accounts**, **Developer portal › Users**.

## 0.2.0 — beta

Plans with a term, paid once and renewed from the portal; usage reports and a viewer role for the
business; the members of a portal approved on their way in; messages, webhooks, email and
announcements; the metrics of the product, and an installation on Kubernetes step by step.

### What it needs

- **[Otoroshi 18.1](https://github.com/MAIF/otoroshi/releases/tag/v18.1.0)** or later and an admin
  key with every right, as for 0.1.1.
- **PostgreSQL 14** or later, two databases.
- Its extensions, optional: the **Threat Protection Suite 1.1.0** and the **LLM extension 0.0.91**
  or later.
- Optional too: an email transport — SMTP, Mailgun, Mailjet or SendGrid — to send the notifications
  by email, and a Prometheus to scrape the metrics of the product.

### What changes

- **Plans with a term** (**Plan › Catalogue & approval › Term**, off by default): 15 days, 3 months,
  a year — the subscriptions of the plan end that long after they start (at once, on acceptance, once
  paid), then expire, their keys disabled on the gateway and kept, whatever the kind of the plan. The
  term is frozen on each subscription when it is asked for; the consumer is told the days before the
  end the plan names (7 and 1 by default), in the portal and by email, then when it expires. The
  portal shows the term on the plan and the end on the subscription. A shorter term, or a term where
  there was none, is a change of contract on a transfer.
- **A paid plan with a term is paid once for it**: a Checkout in payment mode at the price of the
  whole term (or a one-time price at Stripe), with its invoice, Stripe renewing nothing; a bank debit
  waits for its confirmation; a lost event is caught by the reconciliation. Add
  `checkout.session.async_payment_succeeded` and `checkout.session.async_payment_failed` to the
  events of the Stripe webhook.
- **Renewing a subscription with a term**: another term, the same keys — early, from its end, no
  day lost; once expired, from the renewal, its keys working again. From the portal (**Renew**) when
  its plan says so (**Renewable from the portal**: from how many days before the end, until how many
  days after it, how many times), reviewed by a producer when the plan is, paid once first when it is
  paid; by a producer at once, whatever the window (console, `POST …/subscriptions/<id>/renew`,
  `otoroshi-apim subscriptions renew`). Each renewal kept on the subscription. A migration of the
  database.
- **Moving at the end**: an expired subscription moves to another plan and is active again — a
  trial that ended moves to a paid tier, its key kept. A move to a plan paid once for its term is paid
  first, whatever the plan it leaves; a recurring price at Stripe then stops.

- **Usage reports, for the business** (**Reports** in the console): the calls of a period — last
  month, a quarter, a year, from a day to a day — grouped by API, plan, application, team or
  subscription, split by month, week or day, compared with the period before (October against
  September), counted as the usage billing counts them — successful, served, billed — with the prices
  of the plans and the usage amount per currency; downloaded as a spreadsheet (`.xlsx`: the report,
  a sheet per month, a sheet that says how it counts) or CSV; in the url, the admin API
  (`GET …/reports/usage`) and `otoroshi-apim reports usage`. Not an invoice: the quantities and
  prices an invoice, or an internal chargeback, is checked against.
- **A viewer of a workspace**, the role of the business: the dashboards of usage and the reports,
  nothing else — no request log, security event, draft, credential, setting or action; the admin API
  refuses it everything but these. In each workspace it is a viewer of, the selector of the sidebar
  going from one to the other; its search finds the APIs, plans, applications and teams by name and
  leads to their dashboards.
- **From an API, a plan, an application or a subscription**, two links: its dashboards, filtered on
  it — a subscription too —, and its usage report. The dashboards of Observability lead to the report
  of what they are filtered on; an embedded dashboard opens in Observability.
- The rollups keep the calls refused for their quota (429) apart (migration of the analytics database).

- **New members of a portal may wait for an administrator's approval** (**Developer portal ›
  Settings › New members**, off by default): a person who joins — signing up, with an account of the
  installation, through the identity provider — asks, and waits signed in, seeing the public APIs and
  acting on nothing, until an administrator of the workspace accepts them or not (**Workspace settings
  › Members › Requests to join**, counted in the navigation; the admin API; `otoroshi-apim members`).
  Rejected with a message, they may ask again — with new answers — once the delay of the portal has
  passed (7 days by default), never while a request waits, or never, the reviewer deciding so. The
  people of the identity provider may come in as before. Each side told, by email too.
- **Questions on the way in**: the **member** metadata fields marked for the portal, and a
  motivation, asked to the people who join — at sign-up, or on the page **Join** —; the answers kept
  with the decision they were judged on, then the metadata of the membership, which the
  administrators read and complete (`PUT …/members/<user>/metadata`). Audited as `membership.request`,
  `membership.accept`, `membership.reject` and `membership.join`. A migration of the database.

- **Messages.** A person of a portal writes to the workspace — **Messages**, **Ask a question** on an
  API, **Ask about it** on a subscription —, the subject routing the conversation to the team that
  answers (the administrators otherwise), answered from **Messages** in the console or with
  `otoroshi-apim messages`; each side told, by email too when the workspace sends it.

- **Webhooks.** The events of a workspace — what its audit trail records — sent to the endpoints its
  administrators declare, each one taking the types it names (**Workspace settings › Webhooks**, the
  admin API, `otoroshi-apim webhooks`): signed as Standard Webhooks, tried again at 5 s, 5 min, 30 min,
  2 h, 5 h, 10 h and 10 h, then kept 30 days and replayed by hand, the administrators told; an endpoint
  answering 410 or failing for five days turned off; private networks refused unless allowed.

- **Email.** The notifications of a workspace sent by email, once its administrators turn it on —
  to the people of its portal, to its producers, kind by kind (**Workspace settings › Email**) —,
  through the transport of the installation: SMTP, Mailgun, Mailjet or SendGrid (**Global settings ›
  Email**, or `APIM_EMAIL_*`), with a test email and the list of the emails sent.

- **Announcements of an API**, like a blog: posts on its page in the portal, for all its versions,
  its subscribers told in their notifications (console, admin API, `otoroshi-apim announcements`).
  A version deprecated or archived is told to its subscribers too.

- **The usage in finer grain.** On the portal, the usage of one key — a filter of the analytics and
  the request log, and **Usage of this key** on each subscription —, and its history set per portal
  (**Developer portal › Settings › Usage history**: 90 days by default, up to the retention of the
  rollups). In the console, the dashboards and the request log filtered by an endpoint of the API —
  a method and a templated path —, from the calls and from the rollups.

- **Monitoring**: the metrics of the product itself for those who operate it, `GET /api/metrics` in
  the text format of Prometheus (`otoroshi-apim metrics`) — its databases and its gateway, the
  projection queue and the age of what waits, the deployments, the drift, the ingestion and its
  rollups, the background workers, the requests, the webhooks, emails, audit exports, catalogs and
  payments. `APIM_METRICS_TOKEN` opens them and nothing else, on every instance whatever its roles,
  and while the database is down. With 28 alerts and a Grafana dashboard, and in the Helm chart
  `metrics.podMonitor`, `metrics.rules`, `metrics.dashboard` and `secrets.metricsToken`.

- **Install on Kubernetes**, a page of the documentation of its own: an installation with Helm step
  by step — the secrets, the values, the setup of the gateway —, every value of the chart, recipes
  (a test cluster, portals by hostname, exposing only what browsers need, roles split between
  releases, paid plans, single sign-on and email), upgrades, rotations, uninstalling,
  troubleshooting, and the Kustomize overlays.
- **The Helm chart**: `secrets.extraEnv`, the secret variables that have no value of their own —
  Stripe, OIDC, SMTP… —, in a Secret of the chart; `extraEnvFrom`, a Secret or a ConfigMap made
  elsewhere (an external-secrets operator, a vault); the pods restart when a Secret the chart makes
  changes; the controller takes the scheduling values too.

- **Pages instead of windows**: a webhook has a page of its own, reached from its list — its secret,
  a test, its deliveries; **Edit** turns the page into its form; a new webhook leads to it, its secret
  shown once.
  An announcement of an API too, in the console: on its page, written in Markdown — Edit, Preview —
  (`GET …/announcements/<id>`, `otoroshi-apim announcements show`).
  A snapshot of an API, at `…/deployment/snapshots/<n>`: exported, deployed or rolled back to from
  there.
  A version of the design of a portal, at `…/portal/versions/<n>`, restored into the draft from there.
  A team, at `…/settings/teams/<id>`: its members, owners or members, and the APIs and applications
  it owns.
  A remote catalog, at `…/settings/catalogs/<id>`: its settings, its last sync, the APIs it manages,
  a sync previewed then run.
  An audit exporter, at `/settings/audit/exporters/<id>`: its settings, what it delivered, how far
  behind it is, its last error.

- **The page of an API on two levels of tabs**: its groups — Overview, Design, Documentation, Portal,
  Subscriptions, Operate, Settings —, then the pages of the group shown; no scroll whatever the screen.

### Fixed

- **A person signed in on one portal was signed in on the others of the installation** served by
  path: not a member there, they still saw its APIs for signed-in people and could create applications
  in it. A portal now acts only for its members; anyone else sees what any visitor sees.

- **The drift reports and the APIs of the gateway no workspace manages** (`GET /api/gateway/drift-reports`,
  `GET /api/gateway/unmanaged-apis`) answered anyone signed in — a consumer of a portal too, the second
  one naming the APIs of the gateway the product does not manage and their domains. They are the
  producers' and the administrators'.
- **Adopting an API overwrote what the product has no field for.** Its first deployment reset, without
  announcing it, the mTLS, weights, protocols and predicates of its targets, the health checks, load
  balancing and client settings (timeouts, retries, proxy) of its backends, the second paths and the
  headers, query and cookies its routes match, the index and listeners of its plugins, the
  restrictions — lifted for every key of the plan —, the other plugins and the rest of the
  configuration of its plans, its groups, metadata, owner, documentation and testing; its
  subscriptions lost their name, tags and metadata. They are kept in the draft and written back
  (**Settings › Kept from the gateway**), the deployment preview and the drift compare every field
  the product writes, and an adopted name is no longer suffixed twice with its version. An API adopted
  but not deployed yet: its deployment preview now shows what it would change — delete it and adopt
  it again. An API already deployed: compare it with the last deployments Otoroshi keeps of it.
- Instances started at once on an empty database — the replicas of a Kubernetes deployment, at
  their first install — failed their migrations but one, and restarted: they migrate one at a time.
- The Helm chart and the Kubernetes manifests ran the pods as uid 1000, which the image does not
  know: the product could not open its working directory and stopped at start, on a misleading
  `Connection closed`. They run as the user of the image (10001), and their pods no longer get the
  variables Kubernetes adds for each service of the namespace — a service named `apim` would have set
  `APIM_PORT`.

### Known limitations

- **REST APIs only.** The other types — event-driven, MCP, AI, then GraphQL and gRPC — come next.
- **The Threat Protection Suite** has four gaps open
  ([waf#60 to #63](https://github.com/cloud-apim/otoroshi-waf-extension/issues)): the known
  limitations of the documentation say what the product does meanwhile.
- The accessibility of the console and the portal has not been audited.

### Upgrades

From 0.1.1: the new executable or image — its migrations run at start, in place, in both databases.
With paid plans and a term, add `checkout.session.async_payment_succeeded` and
`checkout.session.async_payment_failed` to the events of the Stripe webhook. On Kubernetes, upgrade
the chart with the image: its pods run as the user of the image.

## 0.1.1 — beta

The beta on the release of Otoroshi 18.1: one API key for every API of an application, the requests
to review easier to reach, a person deleted on request, a quickstart and a tutorial played as written.

### What it needs

- **[Otoroshi 18.1](https://github.com/MAIF/otoroshi/releases/tag/v18.1.0)** or later, the jar of its release — no longer a build of its
  `master` — and an admin key with every right.
- **PostgreSQL 14** or later, two databases, as for 0.1.0.
- Its extensions, optional: the **Threat Protection Suite 1.1.0** and the **LLM extension 0.0.91**
  or later, built for Otoroshi 18.1 — the earlier releases do not start on it.

### What changes

- **One API key for every API of an application**: its subscriptions to apikey plans share one
  client id and one secret, each with the quotas, the restrictions and the plugins of its own plan —
  nothing pooled. Chosen on the application (console, portal, admin API `shared_credential`, the
  Kubernetes `Application`), for the subscriptions made from then on; a new secret is taken by
  every API, suspending or closing a subscription cuts its API only.
- **The subscription requests to review lead to themselves** in the console: a notice above the list
  of APIs, the *pending* badge of an API opening its requests, a notice on the page of the API and a
  count on its Subscriptions tab. A request to an API of no team is notified to the administrators
  of its workspace — it was notified to nobody.
- **A person can be deleted** by an installation administrator — Global settings › Users,
  `DELETE /api/users/<id or email>`, `otoroshi-apim users delete` —, with their personal
  applications, whose keys the gateway revokes.
- **The documentation**: a quickstart that makes an installation as in production, a tutorial end to
  end — a producer exposes an API, a consumer subscribes and calls it —, a page for the development
  of the product.

### Fixed

- A producer could adopt an API of the gateway into a team that is not theirs.
- A subscription deleted from the product while the gateway was unreachable kept its key working on
  the gateway: it is removed once the gateway answers.
- `otoroshi-apim subscriptions transfer` announced the new plan of a move that waits for the
  consumer's consent or for a payment: it says it waits.
- The documentation checked the extensions with `sha256sum -c`, which cannot read their checksum
  files (the digest alone): its commands build the line to check.

### Known limitations

- **REST APIs only.** The other types — event-driven, MCP, AI, then GraphQL and gRPC — come next.
- **The Threat Protection Suite** has four gaps open
  ([waf#60 to #63](https://github.com/cloud-apim/otoroshi-waf-extension/issues)): the known
  limitations of the documentation say what the product does meanwhile.
- The accessibility of the console and the portal has not been audited.

### Upgrades

From 0.1.0: the gateway on the release of Otoroshi 18.1, then the new executable or image — its
migrations run at start, in place. The applications keep one key per subscription until they choose
one key for every API.

## 0.1.0 — beta

The first release, for beta testers: the API management console and the developer portal of
Otoroshi, one executable or one image, with its documentation.

### What it needs

- **Otoroshi 18.1** — until it is released, built from the `master` branch of Otoroshi — and an
  admin key with every right.
- **PostgreSQL 14** or later, two databases created beforehand (the application, the analytics).
- Its documentation is attached to the release (`otoroshi-api-management-docs-0.1.0.zip`): a static
  site, served from its root by any static web server (`python3 -m http.server`, its `README.txt`).
- The configuration of the documentation, *Install › Configuration*: an instance that lacks a
  variable it needs names it and does not start. `DEV=true` is for the development stack of the
  repository only.

### What it does

- **APIs as products**: a draft, published as immutable snapshots, deployed to the gateway —
  routes, backends, flows of plugins, versions, deprecation, rollback by redeploying a snapshot.
- **Plans**: keyless, API key, JWT, OAuth2 (local and remote) and mTLS; quotas and rate limits,
  resource filters, selection by claims, approval, visibility, terms; shared policy groups and
  shared resources pinned by version; dictionaries.
- **Consumers**: applications, subscriptions and their credentials, approval workflows, end dates,
  moves between plans; paid plans through Stripe Connect.
- **The developer portal**, one per workspace: the catalogue and its discovery (categories,
  reviews, usage), the documentation and its reference (OpenAPI, AsyncAPI), *try it*,
  subscriptions, credentials, usage; its design — a theme, a home of blocks, pages written as
  Markdoc templates, previewed before they are published.
- **Observability**: the events of the gateway ingested and attributed to APIs, plans and
  applications, pseudonymised, rolled up and kept by retention; dashboards, the request log and
  its export, the security events of the Threat Protection Suite, the AI and MCP audits kept.
- **Administration by program**: the admin API (the console is its client), the CLI, declarative
  documents, remote catalogs from git, S3 or HTTP, Kubernetes resources and their controller,
  promotion of snapshots between installations.
- **Operations**: workspaces, teams and roles, sign-in with OpenID Connect, an audit trail and its
  exporters, secrets sealed at rest, drift detection and adoption of existing Otoroshi APIs, the
  setup of the gateway (the product's key, the data exporter, the routes of the console and the
  portals); instances split by role; the Helm chart and Kubernetes manifests.

### Known limitations

- **REST APIs only.** The other types — event-driven, MCP, AI, then GraphQL and gRPC — come next.
- **One credential per subscription**: a key cannot serve the subscriptions of a consumer to
  several APIs yet (Otoroshi, [#2964](https://github.com/MAIF/otoroshi/issues/2964)).
- **The extensions of the gateway** must be built for the same Otoroshi: the Threat Protection
  Suite and the LLM extension released so far do not run on Otoroshi `master`. Without them, a plan
  that asks for the threat protection is warned, and no AI or MCP audit comes in. With the
  extension, four gaps of the threat protection are open
  ([waf#60 to #63](https://github.com/cloud-apim/otoroshi-waf-extension/issues)).
- The accessibility of the console and the portal has not been audited.

### Upgrades

The migrations run at start. From this release on, a migration that shipped is never changed: a
later release migrates the databases of this one in place.
