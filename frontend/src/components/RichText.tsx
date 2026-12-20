import { memo } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import "./richText.css";

// Descriptions and assistant replies are untrusted. No HTML, remote images
// (including tracking pixels), local navigation or application protocols.
const components: Components = {
  img: () => null,
  a: ({ href, children }) => {
    if (!href || !/^https?:\/\//i.test(href) || !URL.canParse(href)) return <>{children}</>;
    return <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>;
  },
  table: ({ children }) => <div className="rich-table"><table>{children}</table></div>,
};

const plugins = [remarkGfm];

export default memo(function RichText({ text, className = "" }: { text: string; className?: string }) {
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "");
  return <div className={"rich-text " + className}>
    <Markdown skipHtml components={components} remarkPlugins={plugins}>{body}</Markdown>
  </div>;
});
