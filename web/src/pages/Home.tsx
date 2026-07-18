import { Link } from "react-router-dom";
import type { ReactNode } from "react";
import {
  ShieldIcon,
  LockIcon,
  StampIcon,
  FileCheckIcon,
  LayersIcon,
  ArrowRightIcon,
  CheckCircleIcon,
} from "../ui/icons.js";

interface Feature {
  icon: ReactNode;
  title: string;
  body: string;
}

const FEATURES: Feature[] = [
  {
    icon: <LockIcon width={22} height={22} />,
    title: "Confidential by construction",
    body: "Your code, your API keys, and the audit itself run inside an Intel TDX enclave. The host operator — and we ourselves — cannot see inside it.",
  },
  {
    icon: <StampIcon width={22} height={22} />,
    title: "Cryptographically signed",
    body: "Every report is signed with an ed25519 key generated inside the TEE, bound to a hardware attestation quote that proves where it ran.",
  },
  {
    icon: <FileCheckIcon width={22} height={22} />,
    title: "Independently verifiable",
    body: "Each bundle ships with a provenance manifest anyone can check offline — repo hash, model roster, measurement, and signature — even after the VM is gone.",
  },
  {
    icon: <LayersIcon width={22} height={22} />,
    title: "Multi-model consensus",
    body: "Run Claude, OpenAI, and SecretAI auditors in parallel. Findings are merged and de-duplicated across models, each tagged with who found it.",
  },
];

interface Step {
  n: string;
  title: string;
  body: string;
}

const STEPS: Step[] = [
  {
    n: "01",
    title: "Submit",
    body: "Point us at a public or private repo, pick your models, bring your own API keys, and write the audit prompt.",
  },
  {
    n: "02",
    title: "Audit in the enclave",
    body: "Read-only AI auditor agents review the code inside the confidential VM. Nothing leaves the enclave.",
  },
  {
    n: "03",
    title: "Signed report",
    body: "Findings compile into a PDF plus a provenance manifest, sealed with the TEE's hardware-attested key.",
  },
  {
    n: "04",
    title: "Verify",
    body: "Download the bundle and check the signature, attestation, and repo hash yourself — no trust in us required.",
  },
];

const PROOF_POINTS = ["Intel TDX enclave", "Hardware attestation", "ed25519-signed bundle", "Bring your own key"];

export function Home() {
  return (
    <div className="ui-home">
      <header className="ui-home-nav">
        <div className="ui-home-nav__inner">
          <Link to="/" className="ui-home-brand">
            <ShieldIcon width={24} height={24} />
            <span>SCRT Auditor</span>
          </Link>
          <nav className="ui-home-nav__links">
            <a href="#how">How it works</a>
            <Link to="/verify">Verify a bundle</Link>
            <Link to="/login">Log in</Link>
            <Link to="/register" className="ui-btn ui-btn--primary ui-btn--sm">
              Get started
            </Link>
          </nav>
        </div>
      </header>

      <main>
        <section className="ui-home-hero enter">
          <span className="ui-home-eyebrow">
            <span className="ui-home-eyebrow__dot" />
            Running in Intel TDX · live attestation
          </span>
          <h1 className="ui-home-title">
            Code audits you don't have to trust.
            <br />
            <span className="ui-home-title__accent">You can verify them.</span>
          </h1>
          <p className="ui-home-sub">
            SCRT Auditor runs AI security audits inside a confidential VM. Every report is signed by a key that
            provably lives in the enclave — so anyone can confirm the findings came from real code review in a
            sealed environment, not from a prompt you can't see.
          </p>
          <div className="ui-home-cta">
            <Link to="/register" className="ui-btn ui-btn--primary ui-btn--lg">
              Start an audit
              <ArrowRightIcon width={18} height={18} />
            </Link>
            <Link to="/verify" className="ui-btn ui-btn--secondary ui-btn--lg">
              Verify a report bundle
            </Link>
          </div>
          <ul className="ui-home-proof">
            {PROOF_POINTS.map((p) => (
              <li key={p}>
                <CheckCircleIcon width={16} height={16} />
                {p}
              </li>
            ))}
          </ul>
        </section>

        <section className="ui-home-features">
          <div className="ui-home-features__grid enter-stagger">
            {FEATURES.map((f) => (
              <article key={f.title} className="ui-card ui-home-feature">
                <div className="ui-home-feature__icon">{f.icon}</div>
                <h3>{f.title}</h3>
                <p>{f.body}</p>
              </article>
            ))}
          </div>
        </section>

        <section className="ui-home-how" id="how">
          <div className="ui-home-section-head">
            <h2>How it works</h2>
            <p>From a repo URL to a bundle anyone can verify — in four steps.</p>
          </div>
          <ol className="ui-home-steps">
            {STEPS.map((s) => (
              <li key={s.n} className="ui-home-step">
                <span className="ui-home-step__n">{s.n}</span>
                <h3>{s.title}</h3>
                <p>{s.body}</p>
              </li>
            ))}
          </ol>
        </section>

        <section className="ui-home-band">
          <div className="ui-home-band__inner">
            <h2>Audit with proof, not promises.</h2>
            <p>Create an account and run your first cryptographically-signed audit in minutes.</p>
            <div className="ui-home-cta">
              <Link to="/register" className="ui-btn ui-btn--primary ui-btn--lg">
                Get started
                <ArrowRightIcon width={18} height={18} />
              </Link>
              <Link to="/login" className="ui-btn ui-btn--ghost ui-btn--lg">
                Log in
              </Link>
            </div>
          </div>
        </section>
      </main>

      <footer className="ui-home-footer">
        <div className="ui-home-footer__inner">
          <span className="ui-home-brand">
            <ShieldIcon width={18} height={18} />
            SCRT Auditor
          </span>
          <span className="u-muted u-text-sm">Runs on SecretVM · Intel TDX confidential computing</span>
          <Link to="/verify" className="u-text-sm">
            Verify a bundle
          </Link>
        </div>
      </footer>
    </div>
  );
}
