import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

type Story = { id: string; date: string; title: string; body: string };

/** One date per edition; the change history remains a separate tab. */
export function StudioIssue({ items, renderText }: { items: Story[]; renderText: (text: string) => ReactNode }) {
  const { i18n } = useTranslation();
  return <div className="pe-2 [overflow-wrap:anywhere]">
    {items.map((story, index) => (
      <article key={story.id} className="border-t border-[var(--color-border)] py-4 first:border-0 first:pt-1">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <h3 className="text-[16px] font-semibold leading-snug">{story.title}</h3>
          {story.date !== items[index - 1]?.date && <time className="text-xs text-[var(--color-muted)]" dateTime={story.date}>
            {new Date(story.date).toLocaleDateString(i18n.language, { dateStyle: "long", timeZone: "UTC" })}
          </time>}
        </div>
        {renderText(story.body)}
      </article>
    ))}
  </div>;
}
