import "./globals.css";

export const metadata = {
  title: "Relay | Try a payment without a connection",
  description: "See how a practice payment waits offline and reaches the demo ledger when you reconnect."
};

export default function Layout({ children }) {
  return <html lang="en"><body>{children}</body></html>;
}
