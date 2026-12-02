// The Live site tab: Lighthouse and the accessibility crawl, measured on the
// site as deployed today rather than the audited commit.
import { GradeBadge } from '@/components/grade-badge';
import { Callout } from '@/components/kit';
import { reportCard } from '@/lib/grading';

import { A11yCard, WebCard } from './cards/live';
import { StepCards } from './code-tab';
import { useRepo } from './parts';

export function LiveTab() {
  const { s } = useRepo();
  const rc = reportCard(s);
  return (
    <>
      <Callout>These numbers come from the site as it is deployed today, not from the commit the code checks audited (code as of {s.commit_date}).</Callout>
      <div className="mb-3.5 flex gap-4">
        {['performance', 'accessibility'].map((id) => {
          const c = rc.cats.find((x) => x.id === id)!;
          return (
            <span key={id} className="inline-flex items-center gap-1.5 font-medium">
              <GradeBadge grade={c.pts == null ? null : c.letter} label={c.label} explain={id} /> {c.label}
            </span>
          );
        })}
      </div>
      <StepCards s={s} steps={[['web', 'Performance and accessibility (Lighthouse)', WebCard, true], ['a11y', 'Accessibility crawl', A11yCard, true]]} />
    </>
  );
}
