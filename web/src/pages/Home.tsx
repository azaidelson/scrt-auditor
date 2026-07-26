import { Link } from "react-router-dom";
import { ShieldIcon, ArrowRightIcon, CheckCircleIcon } from "../ui/icons.js";

/** Illustrative signed-manifest excerpt for the hero proof panel. Not real audit
 * data — it mirrors the actual provenance manifest schema so the page shows the
 * product's real output shape rather than abstract marketing. */
const MANIFEST_LINES: Array<{ k: string; v: string; accent?: boolean }> = [
  { k: "repo", v: '"github.com/acme/ledger"' },
  { k: "commit", v: '"a1f9c3e…"' },
  { k: "models", v: '["claude-opus-4-8", "gpt-5"]' },
  { k: "findings", v: "14" },
  { k: "tee", v: '"intel-tdx"', accent: true },
  { k: "measurement", v: '"9c1e…b7"' },
  { k: "signature", v: '"ed25519:5f2a…d0"', accent: true },
];

const VERIFY_CHECKS = ["signature valid", "attestation genuine", "repo hash matches"];

const FACTS = ["Intel TDX enclave", "your models & keys", "your custom prompt", "ed25519-signed bundle"];

const BUNDLE = [
  { name: "report.pdf", note: "human-readable findings" },
  { name: "provenance.json", note: "signed manifest" },
  { name: "signature.sig", note: "ed25519 over canonical bytes" },
  { name: "pubkey.pem", note: "key born inside the TEE" },
  { name: "attestation.txt", note: "raw TDX quote" },
];

const STEPS = [
  { n: "01", t: "Submit", d: "Your repo, your models & keys, your audit prompt." },
  { n: "02", t: "Audit in the enclave", d: "Read-only agents review the code. Nothing leaves." },
  { n: "03", t: "Sign", d: "Findings sealed with the TEE's attested key." },
  { n: "04", t: "Verify", d: "Anyone checks the bundle offline." },
];

export function Home() {
  return (
    <div className="ui-home">
      <header className="ui-home-nav">
        <div className="ui-home-nav__inner">
          <Link to="/" className="ui-home-brand">
            <ShieldIcon width={22} height={22} />
            <span>SCRT Auditor</span>
          </Link>
          <nav className="ui-home-nav__links">
            <a href="#bundle">The bundle</a>
            <a href="#how">How it works</a>
            <Link to="/verify">Verify</Link>
            <Link to="/login">Log in</Link>
            <Link to="/register" className="ui-btn ui-btn--primary ui-btn--sm">
              Get started
            </Link>
          </nav>
        </div>
      </header>

      <main>
        {/* Asymmetric hero: claim on the left, real signed artifact on the right. */}
        <section className="ui-home-hero enter">
          <div className="ui-home-hero__copy">
            <div className="ui-home-status">
              <span className="ui-home-status__dot" />
              tee://intel-tdx · attestation live
            </div>
            <h1 className="ui-home-title">
              You have to review your code with AI.
              <br />
              SCRT Auditor lets you <span className="ui-home-title__mark">prove</span> you did.
            </h1>
            <p className="ui-home-sub">
              You bring the AI agents — your own models, your API keys, and the audit prompt you
              write. SCRT Auditor runs them over your code inside a confidential VM and signs the
              result with a key that provably never left the enclave, so anyone can verify what ran,
              on which models, and what it found — long after the machine is gone.
            </p>
            <div className="ui-home-cta">
              <Link to="/register" className="ui-btn ui-btn--primary ui-btn--lg">
                Start an audit
                <ArrowRightIcon width={18} height={18} />
              </Link>
              <Link to="/verify" className="ui-btn ui-btn--secondary ui-btn--lg">
                Verify a bundle
              </Link>
            </div>
            <ul className="ui-home-facts">
              {FACTS.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          </div>

          <div className="ui-home-proof" aria-hidden="true">
            <div className="ui-home-proof__bar">
              <span className="ui-home-proof__dots">
                <i /> <i /> <i />
              </span>
              <span className="ui-home-proof__file">audit-provenance.json — signed in TEE</span>
            </div>
            <pre className="ui-home-proof__body">
              <span className="ui-home-proof__brace">{"{"}</span>
              {MANIFEST_LINES.map((l) => (
                <span className="ui-home-proof__line" key={l.k}>
                  {"  "}
                  <span className="ui-home-proof__key">"{l.k}"</span>:{" "}
                  <span className={l.accent ? "ui-home-proof__val ui-home-proof__val--accent" : "ui-home-proof__val"}>
                    {l.v}
                  </span>
                  ,
                </span>
              ))}
              <span className="ui-home-proof__brace">{"}"}</span>
            </pre>
            <div className="ui-home-proof__checks">
              {VERIFY_CHECKS.map((c) => (
                <span key={c} className="ui-home-proof__check">
                  <CheckCircleIcon width={15} height={15} />
                  {c}
                </span>
              ))}
            </div>
          </div>
        </section>

        {/* The bundle: what you actually get — concrete, not abstract cards. */}
        <section className="ui-home-bundle" id="bundle">
          <div className="ui-home-bundle__lead">
            <h2>Every audit ships a proof, not a promise.</h2>
            <p>
              You get a single bundle that stands on its own. No account, no server, no trust in us
              required to check it — the signature, the hardware attestation, and the repo hash all
              verify offline.
            </p>
            <Link to="/verify" className="ui-home-inline-link">
              Verify a report bundle <ArrowRightIcon width={15} height={15} />
            </Link>
          </div>
          <div className="ui-home-tree">
            <div className="ui-home-tree__root">audit-bundle.zip</div>
            <ul>
              {BUNDLE.map((f, i) => (
                <li key={f.name}>
                  <span className="ui-home-tree__branch">{i === BUNDLE.length - 1 ? "└──" : "├──"}</span>
                  <span className="ui-home-tree__name">{f.name}</span>
                  <span className="ui-home-tree__note">{f.note}</span>
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* Compact inline flow instead of four identical step-cards. */}
        <section className="ui-home-how" id="how">
          <h2 className="ui-home-how__title">How it works</h2>
          <ol className="ui-home-flow">
            {STEPS.map((s, i) => (
              <li key={s.n} className="ui-home-flow__step">
                <span className="ui-home-flow__n">{s.n}</span>
                <div>
                  <h3>{s.t}</h3>
                  <p>{s.d}</p>
                </div>
                {i < STEPS.length - 1 && <span className="ui-home-flow__arrow" aria-hidden="true">→</span>}
              </li>
            ))}
          </ol>
        </section>

        {/* Self-referential proof — distinctive and true for this product. */}
        <section className="ui-home-selfproof">
          <div className="ui-home-selfproof__inner">
            <div>
              <h2>This page is running inside a TEE right now.</h2>
              <p>
                The auditor runs on SecretVM (Intel TDX). Don't take our word for it — the same
                hardware attestation that signs your reports covers this deployment. Verify it, then
                run an audit.
              </p>
            </div>
            <div className="ui-home-cta">
              <Link to="/register" className="ui-btn ui-btn--primary ui-btn--lg">
                Start an audit
                <ArrowRightIcon width={18} height={18} />
              </Link>
              <Link to="/verify" className="ui-btn ui-btn--ghost ui-btn--lg">
                Verify a bundle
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
