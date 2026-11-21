/**
 * Markdown with LaTeX: $inline$, $$display$$, GFM tables/lists.
 * Raw HTML is NOT rendered (react-markdown default), so notes can't inject markup.
 * Internal links (/library/…) stay in the app; links ending in #cite render as
 * citation chips.
 */
import { memo } from "react";
import ReactMarkdown from "react-markdown";
import { Link } from "react-router";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";

const remarkPlugins = [remarkGfm, remarkMath];
const rehypePlugins: Parameters<typeof ReactMarkdown>[0]["rehypePlugins"] = [
  [rehypeKatex, { throwOnError: false, strict: "ignore", trust: false }],
];

export const Markdown = memo(function Markdown({ source }: { source: string }) {
  return (
    <div className="prose">
      <ReactMarkdown
        remarkPlugins={remarkPlugins}
        rehypePlugins={rehypePlugins}
        components={{
          a: ({ node: _n, href = "", children, title }) => {
            if (href.startsWith("/")) {
              const cite = href.endsWith("#cite");
              return (
                <Link to={cite ? href.slice(0, -5) : href} className={cite ? "cite-chip" : undefined} title={title}>
                  {children}
                </Link>
              );
            }
            return (
              <a href={href} title={title} target="_blank" rel="noopener noreferrer">
                {children}
              </a>
            );
          },
        }}
      >
        {source}
      </ReactMarkdown>
    </div>
  );
});
