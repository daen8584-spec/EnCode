// Estúdio Web is HTML and CSS only, and kids' scripts never run in its preview. This stands in for
// @codemirror/lang-javascript, which lang-html imports for <script> and on* attributes, so the bundle
// leaves out the JavaScript grammar. Script content is shown as plain text.
import { StreamLanguage, LanguageSupport } from "@codemirror/language";

const plain = StreamLanguage.define({ name: "text", token: (stream) => { stream.skipToEnd(); return null; } });
// lang-html calls parser.configure() on the JavaScript parser; a plain-text parser has nothing to configure.
plain.parser.configure = function () { return this; };

export const javascriptLanguage = plain;
export const typescriptLanguage = plain;
export const jsxLanguage = plain;
export const tsxLanguage = plain;
export const javascript = () => new LanguageSupport(plain);
