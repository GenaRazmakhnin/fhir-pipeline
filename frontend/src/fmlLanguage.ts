import { StreamLanguage } from "@codemirror/language";
import { tags } from "@lezer/highlight";
export const fml = StreamLanguage.define({
  tokenTable: { fmlFunction: tags.function(tags.variableName) },
  token(stream) {
    if (stream.eatSpace()) return null;
    if (stream.match("//")) {
      stream.skipToEnd();
      return "comment";
    }
    if (stream.match(/^(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/))
      return "string";
    if (
      stream.match(
        /^(map|uses|imports|as|alias|source|target|group|then|where|check|log|extends|conceptmap|prefix|default|let)\b/
      )
    )
      return "keyword";
    if (stream.match(/^\w+(?=\()/)) return "fmlFunction";
    if (stream.match(/^[A-Z]\w*/)) return "typeName";
    if (stream.match(/^\d+(\.\d+)?/)) return "number";
    if (stream.match(/^(->|=|:)/)) return "operator";
    if (!stream.match(/^\w+/)) stream.next();
    return null;
  },
});
