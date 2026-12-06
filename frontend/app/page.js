import Preview from "./preview";
import Workspace from "./workspace";

const steps = [
  ["01", "Make a practice payment", "Pick a demo contact and an amount. No bank details or sign-in are needed in the public demo."],
  ["02", "See what happens offline", "Switch on Practice offline. Relay saves your request in this browser and shows that it is waiting."],
  ["03", "Reconnect and check the result", "Switch Practice offline off. Relay sends the request and shows whether the demo server confirmed it."]
];

export default function Home() {
  return <>
    <header className="site-header">
      <nav aria-label="Main navigation" className="wrap flex items-center justify-between gap-5">
        <a className="brand" href="#top"><span aria-hidden="true">↗</span> Relay</a>
        <div className="flex items-center gap-5">
          <a className="hidden text-sm font-semibold text-slate-600 sm:inline" href="#how">How it works</a>
          <a className="button button-small" href="#try">Try the demo <span aria-hidden="true">↗</span></a>
        </div>
      </nav>
    </header>
    <main id="top">
      <section className="hero">
        <div className="wrap hero-grid">
          <div className="hero-copy">
            <p className="eyebrow"><i /> OFFLINE PAYMENT SIMULATOR</p>
            <h1>What if your internet drops <em>mid-payment?</em></h1>
            <p className="hero-description">Relay saves your practice payment when you go offline. When you reconnect, it sends the request and shows you what happened.</p>
            <div className="flex flex-wrap gap-3">
              <a className="button" href="#try">Try a practice payment <span aria-hidden="true">↗</span></a>
              <a className="button secondary" href="#how">See how it works <span aria-hidden="true">↓</span></a>
            </div>
            <p className="disclaimer">Practice money only. No bank or UPI connection.</p>
          </div>
          <Preview />
        </div>
      </section>
      <section id="how" className="wrap section">
        <p className="eyebrow">A QUICK WALKTHROUGH</p>
        <h2>From waiting to confirmed</h2>
        <div className="mt-7 grid gap-4 md:grid-cols-3">
          {steps.map(([number, title, description]) => <article className="step-card panel" key={number}>
            <span aria-hidden="true">{number}</span><h3>{title}</h3><p>{description}</p>
          </article>)}
        </div>
      </section>
      <Workspace />
      <section className="wrap section detail">
        <div><p className="eyebrow">UNDER THE HOOD</p><h2>What Relay does with each request</h2></div>
        <div className="grid gap-3">
          <details className="panel"><summary>What gets saved offline?</summary><p>IndexedDB stores the demo sender, recipient, amount and progress. A saved request stays on your device until it can reach the server.</p></details>
          <details className="panel"><summary>Where does the request go?</summary><p>Spring Boot encrypts the payment information and forwards the packet through five virtual devices. A virtual bridge hands it to the settlement service.</p></details>
          <details className="panel"><summary>What happens if the same packet arrives twice?</summary><p>The server checks the encrypted packet against its duplicate records. When a transfer settles, both balances and the ledger entry are saved in one database transaction.</p></details>
        </div>
      </section>
    </main>
    <footer className="wrap footer"><a className="brand" href="#top"><span aria-hidden="true">↗</span> Relay</a><p>Offline payment simulator · No real money</p><a href="/classic">Classic dashboard ↗</a></footer>
  </>;
}
