// Everything Estúdio Web uses from CodeMirror, as one module.
export { EditorState, EditorSelection, Compartment } from "@codemirror/state";
export { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection, placeholder } from "@codemirror/view";
export { defaultKeymap, history, historyKeymap, indentWithTab, undo, redo } from "@codemirror/commands";
export { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from "@codemirror/autocomplete";
export { bracketMatching, indentOnInput, syntaxHighlighting, HighlightStyle, foldGutter, ensureSyntaxTree, syntaxTree } from "@codemirror/language";
export { highlightSelectionMatches } from "@codemirror/search";
export { html } from "@codemirror/lang-html";
export { css } from "@codemirror/lang-css";
export { python } from "@codemirror/lang-python";
export { tags } from "@lezer/highlight";
