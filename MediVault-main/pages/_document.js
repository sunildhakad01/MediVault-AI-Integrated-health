import Document, { Head, Html, Main, NextScript } from "next/document";
import { localeFromCookie } from "../lib/i18n";

// Puts the middleware's per-request CSP nonce on every script Next renders.
export default class AppDocument extends Document {
  static async getInitialProps(ctx) {
    const initial = await Document.getInitialProps(ctx);
    const nonce = ctx.req?.headers?.["x-nonce"];
    return { ...initial, nonce: typeof nonce === "string" ? nonce : undefined, lang: localeFromCookie(ctx.req?.headers?.cookie) };
  }

  render() {
    const { nonce, lang } = this.props;
    return (
      <Html lang={lang || "en"}>
        <Head nonce={nonce} />
        <body>
          <Main />
          <NextScript nonce={nonce} />
        </body>
      </Html>
    );
  }
}
