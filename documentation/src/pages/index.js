import Link from '@docusaurus/Link';
import Layout from '@theme/Layout';
import Heading from '@theme/Heading';
import CodeBlock from '@theme/CodeBlock';
import Video from '@site/src/components/Video';
import styles from './index.module.css';

const capabilities = [
  {
    kicker: 'Catalogue',
    title: 'One API, N plans, N auth mechanisms',
    body: 'An API carries its routes once; its plans carry the policy — auth mechanism, rate limit, quotas, resource filtering, visibility. Adding a tier is a catalogue operation, never an infrastructure one.',
  },
  {
    kicker: 'Lifecycle',
    title: 'Edit a draft, publish a snapshot',
    body: 'You always edit a draft. Publishing freezes an immutable, dated snapshot; deploying pushes that snapshot to the gateway after showing its diff. Rollback is the redeployment of an earlier snapshot.',
  },
  {
    kicker: 'Subscriptions',
    title: 'An approval workflow that is yours',
    body: 'Automatic or manual review, a usage statement, terms of use, a request form made of typed fields. A subscription becomes an Otoroshi apikey only once it is accepted, and moves to an equivalent plan without changing its key. An application can call every API it subscribes to with one key, each subscription keeping its own quotas.',
  },
  {
    kicker: 'Gateway',
    title: 'Never in the request path',
    body: 'The product projects policies into Otoroshi through its Admin API, and Otoroshi enforces them. Operations are asynchronous and replayable: if the product is down, traffic still flows.',
  },
  {
    kicker: 'Gateway',
    title: 'Transparent, not opaque',
    body: 'From any API you reach the Otoroshi entity it projects, read it, and see when someone changed it by hand: drift is detected, readable, and repaired by redeploying. Existing Otoroshi APIs can be adopted without being overwritten.',
  },
  {
    kicker: 'Portal',
    title: 'One developer portal per workspace',
    body: 'A themable catalogue with multilingual documentation, an OpenAPI and AsyncAPI reference rendered by Scalar, the reference of MCP servers, with a try-it that uses the consumer\'s own credentials, the announcements of each API, applications, credentials, live quotas and usage, key by key, and a conversation with the workspace — the team of the API answering.',
  },
  {
    kicker: 'Analytics',
    title: 'Usage in the catalogue\'s vocabulary',
    body: 'An ingester receives Otoroshi events and attributes every call to its API, plan, subscription and application at ingestion — dashboards speak of products and plans, not of routes.',
  },
  {
    kicker: 'Events',
    title: 'Told, by email, by webhook',
    body: 'A request to review, a subscription accepted, a version deprecated: the people it concerns are told in the product, and by email — SMTP, Mailgun, Mailjet, SendGrid — when a workspace turns it on. Every event of a workspace reaches your systems through webhooks, signed as Standard Webhooks, retried and replayed.',
  },
  {
    kicker: 'GitOps',
    title: 'Everything is administrable by program',
    body: 'The console is a client of the admin API, so every action replays from the CLI. APIs are declarative documents you can apply, and remote catalogs — HTTP, git or S3 — reconcile them on a schedule.',
  },
  {
    kicker: 'Open',
    title: 'Apache 2.0 across the critical path',
    body: 'Audit, drift, API products, multi-tenancy, shared policy groups — what other platforms gate behind a licence ships open, on top of an open gateway.',
  },
];

// the APIs the extensions of the gateway serve themselves, managed as any other: after the capabilities, with them
const apiTypes = [
  {
    kicker: 'AI inference APIs',
    title: 'An OpenAI-compatible API, sold by the token',
    body: 'The providers and models of the gateway behind one API — chat, responses, embeddings, images, audio, moderation. Its plans choose the models each key may call and give each subscription a budget in tokens and dollars; its dashboards say what it cost and its environmental footprint.',
    to: '/docs/extension-apis/ai-inference',
  },
  {
    kicker: 'MCP servers',
    title: 'Tools for agents, with a key each',
    body: 'An MCP virtual server exposed as an API: its tools quoted per subscription, some kept away by name. The portal shows its reference as Scalar shows an OpenAPI, tries each tool, lends them to a chat, and shows the MCP Apps of the tools; its clients speak the stateless revision of MCP.',
    to: '/docs/extension-apis/mcp-servers',
  },
  {
    kicker: 'Event broker APIs',
    title: 'Kafka, RabbitMQ, Pulsar, Redis, MQTT over HTTP',
    body: 'Channels of event brokers published and consumed through the gateway — POST, ndjson, Server-Sent Events, websockets, request-reply —, each event a CloudEvent. Quotas of events per subscription; an AsyncAPI made from what the gateway serves, the events of the producer in it.',
    to: '/docs/extension-apis/event-brokers',
  },
];

const layers = [
  { num: '01', name: 'Describe', desc: 'An API, its resources and backends, its plans, its documentation in any language — in a draft that never reaches the gateway.' },
  { num: '02', name: 'Publish', desc: 'Freeze an immutable snapshot of the draft, with the pinned versions of the shared policy groups it uses.' },
  { num: '03', name: 'Deploy', desc: 'Project the snapshot as an Otoroshi Api entity, after a dry run that shows what changes on the gateway.' },
  { num: '04', name: 'Consume', desc: 'Consumers subscribe from the portal; accepted subscriptions become apikeys; every call is counted and attributed.' },
];

const quickstart = `# PostgreSQL, Otoroshi 18.3.0 and the product, configured as in production
docker run -d --name apim-postgres -p 5432:5432 -e POSTGRES_USER=apim \\
  -e POSTGRES_PASSWORD=… -e POSTGRES_DB=apim postgres:17
set -a; . ./otoroshi.env; set +a; java -jar otoroshi.jar

# the product: its setup on the gateway, then the server
set -a; . ./apim.env; set +a
./otoroshi-apim setup --only key,exporter --product-url http://localhost:9000
./otoroshi-apim

# a first API, from a file
./otoroshi-apim apply default -f hello.yaml --publish --deploy`;

function Hero() {
  return (
    <header className={styles.hero}>
      <div className="container">
        <div className={styles.heroLayout}>
          <div>
            <div className={styles.heroEyebrow}>Cloud APIM · for Otoroshi</div>
            <Heading as="h1" className={styles.heroTitle}>
              <span className={styles.heroAccent}>API management</span> for Otoroshi
            </Heading>
            <p className={styles.heroSubtitle}>
              An API management console and a developer portal on top of the Otoroshi gateway. Describe your APIs as
              products, publish them, let consumers subscribe and follow their usage — without ever opening the
              gateway, and without the product ever standing in the request path.
            </p>
            <div className={styles.heroButtons}>
              <Link className={styles.buttonPrimary} to="/docs/overview">
                Read the docs
              </Link>
              <Link className={styles.buttonGhost} to="/docs/quickstart">
                Quickstart
              </Link>
              <Link className={styles.buttonGhost} to="/docs/tutorial">
                Tutorial
              </Link>
              <Link className={styles.buttonGhost} href="https://github.com/cloud-apim/otoroshi-api-management">
                GitHub
              </Link>
            </div>
          </div>
          <img className={styles.heroLogo} src={require('@site/static/img/mascot.webp').default} alt="" />
        </div>
      </div>
    </header>
  );
}

// the product in 30 seconds, and the tutorial filmed
function Showreel() {
  return (
    <section className={styles.section}>
      <div className="container">
        <div className={styles.sectionTag}>See it</div>
        <Heading as="h2" className={styles.sectionTitle}>
          The product in 30 seconds
        </Heading>
        <p className={styles.sectionLede}>
          The console, the developer portal, the AI APIs, the MCP servers and the event channels — and, when you have
          five minutes, <Link to="/docs/tutorial">the tutorial, filmed</Link>: an API exposed, subscribed to, called and
          measured, end to end.
        </p>
        <div className={styles.showreel}>
          <Video src="/video/teaser.mp4" poster="/video/teaser.jpg" />
        </div>
      </div>
    </section>
  );
}

function Layers() {
  return (
    <section className={styles.section}>
      <div className="container">
        <div className={styles.sectionTag}>How it works</div>
        <Heading as="h2" className={styles.sectionTitle}>
          From a description to traffic
        </Heading>
        <p className={styles.sectionLede}>
          Three objects with three lifetimes — the draft you edit, the snapshots you publish, the deployment that
          references one of them — and a gateway that only ever receives what was published.
        </p>
        <div className={styles.layers}>
          {layers.map((layer) => (
            <div className={styles.layer} key={layer.num}>
              <span className={styles.layerNum}>{layer.num}</span>
              <span className={styles.layerName}>{layer.name}</span>
              <p className={styles.layerDesc}>{layer.desc}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function Capabilities() {
  return (
    <section className={`${styles.section} ${styles.sectionAlt}`}>
      <div className="container">
        <div className={styles.sectionTag}>Capabilities</div>
        <Heading as="h2" className={styles.sectionTitle}>
          Two faces of one thing
        </Heading>
        <p className={styles.sectionLede}>
          A console where producers describe products and plans and review subscriptions, and a portal where consumers
          discover, subscribe, try and follow their consumption — over one admin API.
        </p>
        <div className={styles.grid}>
          {capabilities.map((c) => (
            <div className={styles.card} key={c.title}>
              <div className={styles.cardKicker}>{c.kicker}</div>
              <div className={styles.cardTitle}>{c.title}</div>
              <p className={styles.cardBody}>{c.body}</p>
            </div>
          ))}
        </div>
        {/* beside the HTTP APIs, the APIs the extensions of the gateway serve: each one its article */}
        <Heading as="h3" className={styles.subTitle}>
          Beyond HTTP: AI, MCP and event APIs
        </Heading>
        <p className={styles.sectionLede}>
          The APIs the extensions of Otoroshi serve themselves, described, sold through plans, subscribed to, documented
          and measured like the others — what their plans count is what they sell.
        </p>
        <div className={styles.grid}>
          {apiTypes.map((c) => (
            <Link className={`${styles.card} ${styles.cardLink}`} to={c.to} key={c.kicker}>
              <div className={styles.cardKicker}>{c.kicker}</div>
              <div className={styles.cardTitle}>{c.title}</div>
              <p className={styles.cardBody}>{c.body}</p>
              <span className={styles.cardMore}>Read more →</span>
            </Link>
          ))}
        </div>
      </div>
    </section>
  );
}

function Start() {
  return (
    <section className={styles.section}>
      <div className="container">
        <div className={styles.sectionTag}>Get going</div>
        <Heading as="h2" className={styles.sectionTitle}>
          An installation in a few commands
        </Heading>
        <p className={styles.sectionLede}>
          The quickstart makes an installation on your machine — PostgreSQL, Otoroshi 18.3.0 and the product, configured
          as in production — and calls a first API through the gateway; the tutorial walks through the console and the
          portal, a screen at each step.
        </p>
        <div className={styles.snippet}>
          <CodeBlock language="bash">{quickstart}</CodeBlock>
        </div>
      </div>
    </section>
  );
}

export default function Home() {
  return (
    <Layout
      title="API management for Otoroshi"
      description="The API management console and developer portal for the Otoroshi API gateway: products, plans, subscriptions, credentials, a developer portal per workspace, analytics and GitOps.">
      <Hero />
      <main>
        <Showreel />
        <Layers />
        <Capabilities />
        <Start />
      </main>
    </Layout>
  );
}
