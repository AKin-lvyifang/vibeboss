import { T, useGT } from "gt-react";
import type { ReactNode } from "react";

export interface OnboardingChapter {
  /** Page heading. */
  readonly title: string;
  /** Short name for the table of contents. */
  readonly label: string;
  /** The action button in the last panel. */
  readonly cta: string;
  /** Speech bubbles per panel; a panel can hold two. */
  readonly panels: ReadonlyArray<ReadonlyArray<ReactNode>>;
  /** Sound effect per panel, empty for none. */
  readonly sounds: ReadonlyArray<string>;
}

/** The comic's eight chapters: 0–3 basics, 4–6 advanced, 7 the first project. */
export function useOnboardingChapters(): ReadonlyArray<OnboardingChapter> {
  const gt = useGT();
  return [
    {
      title: gt`What VibeBoss is`,
      label: gt`Meet VibeBoss`,
      cta: gt`Start building your team`,
      panels: [
        [
          <T key="a">
            Plans to write, designs to draw, research to sort… one person can't keep up!
          </T>,
        ],
        [
          <T key="a">
            Open <b>VibeBoss</b> and switch to boss mode!
          </T>,
        ],
        [
          <T key="a">I just say what I want...</T>,
          <T key="b">
            Got it! I'll split the work and hand it to <b>Codex, Antigravity and DeepSeek</b>!
          </T>,
        ],
        [<T key="a">Set up your AI team in 3 minutes. Let's go.</T>],
      ],
      sounds: [gt`Bzzz...`, gt`Click!`, gt`Whoosh!`, ""],
    },
    {
      title: gt`Hire your first AI staff`,
      label: gt`Install agents`,
      cta: gt`Install agents`,
      panels: [
        [<T key="a">The studio is ready, but the desks are empty. Time to hire some help!</T>],
        [
          <T key="a">
            Install at least one of <b>Claude, Codex or Antigravity</b> as your lead. It splits the
            work and hands it out.
          </T>,
        ],
        [
          <T key="a">
            Pick them and they install in the background, no waiting. Sign in later in Settings.
          </T>,
        ],
        [<T key="a">Pick your first AI staff and install them in the background.</T>],
      ],
      sounds: [gt`So empty…`, gt`Ta-da!`, gt`Ding! All here!`, ""],
    },
    {
      title: gt`You're the boss: team and rules`,
      label: gt`Team and rules`,
      cta: gt`Confirm the suggested team`,
      panels: [
        [
          <T key="a">
            Based on who you picked, VibeBoss lines up a <b>lead and a team with roles</b>.
          </T>,
        ],
        [<T key="a">Change the lead and the five roles any time. Confirm and it takes effect.</T>],
        [
          <T key="a">
            Default lead rules come set up too, so everyone works your way without repeating
            yourself.
          </T>,
        ],
        [
          <T key="a">
            To change the rules later, no need to write them by hand: open <b>Guided setup</b> and
            answer a few questions.
          </T>,
          <T key="b">Got it, I'll adjust as I go.</T>,
        ],
        [<T key="a">The team is lined up. Confirm the plan to turn it on.</T>],
      ],
      sounds: [gt`Swish!`, gt`Clack!`, gt`Shine...`, "", gt`All set!`],
    },
    {
      title: gt`Files that never get messed up`,
      label: gt`Meet Git`,
      cta: gt`Connect GitHub`,
      panels: [
        [
          <T key="a">
            Editing a plan used to mean fearing for the original. My desktop is full of "final_v9"…
          </T>,
        ],
        [
          <T key="a">
            VibeBoss uses <b>Git</b> to open a <b>parallel draft</b>. AI edits the draft and never
            touches the original.
          </T>,
        ],
        [<T key="a">Once the changes check out, they merge back into the real version.</T>],
        [
          <T key="a">
            All of this happens on its own. Connect <b>GitHub</b> for a cloud backup: enter a code
            in the browser and you come right back. Or keep it on this computer only.
          </T>,
        ],
      ],
      sounds: [gt`Swoosh!`, gt`Whoosh!`, gt`Ding! Merged`, ""],
    },
    {
      title: gt`Give your staff built-in skills`,
      label: gt`Built-in skills`,
      cta: gt`Install built-in skills`,
      panels: [
        [<T key="a">Chatting isn't enough. Give the team the right professional tools.</T>],
        [
          <T key="a">
            Built in: the <b>Fdesign series</b> for design, the <b>video series</b> for videos,{" "}
            <b>human-doc-writing</b> for documents, <b>write-a-prd</b> for PRDs, and the{" "}
            <b>Feishu skill pack</b>.
          </T>,
        ],
        [
          <T key="a">
            Once installed, pages, plans and Feishu teamwork all come with a proven method.
          </T>,
        ],
        [<T key="a">Check the skills you need and install them in one go.</T>],
      ],
      sounds: ["", gt`Clang!`, gt`Geared up!`, ""],
    },
    {
      title: gt`Meet memory and the knowledge base`,
      label: gt`Memory and knowledge`,
      cta: gt`Set up memory and knowledge`,
      panels: [
        [<T key="a">Explaining your background and preferences again in every new chat?</T>],
        [
          <T key="a">
            <b>Personal memory</b> keeps your work preferences, and the{" "}
            <b>project knowledge base</b> keeps confirmed conclusions, so the next chat picks up
            where you left off.
          </T>,
        ],
        [
          <T key="a">
            Two steps: set up a <b>text generator</b> with an API key for personal memory, then pick
            a <b>memory model</b> for project memory.
          </T>,
        ],
        [<T key="a">Two steps, and the team records your preferences and project conclusions.</T>],
      ],
      sounds: [gt`I forgot…`, gt`Noted!`, "", ""],
    },
    {
      title: gt`Meet the Today page`,
      label: gt`Today and to-dos`,
      cta: gt`Set up the Today page`,
      panels: [
        [
          <T key="a">
            Mentions in groups, meeting notes, to-dos in DMs… scattered everywhere and easy to miss.
          </T>,
        ],
        [
          <T key="a">
            The <b>Today page</b> gathers to-dos and progress into one clear daily list.
          </T>,
        ],
        [
          <T key="a">
            If your company uses <b>Feishu</b>, add <b>Doubao Work</b> to collect message to-dos and
            daily reports. Allow <b>Mac Calendar</b> to sync your schedule.
          </T>,
        ],
        [<T key="a">Open the Today page each morning and the day's priorities are clear.</T>],
      ],
      sounds: [gt`Ding-dong!`, gt`All sorted!`, "", ""],
    },
    {
      title: gt`Create your first project`,
      label: gt`New project`,
      cta: gt`Choose a project folder`,
      panels: [
        [
          <T key="a">
            In VibeBoss, <b>one project is one folder</b>. Its files and memory live together.
          </T>,
        ],
        [<T key="a">Plans, pages or data, anything works. Pick a folder to begin.</T>],
        [
          <T key="a">
            In the workspace, the sidebar comes with a <b>sample project</b>. Open it to see how a
            team really works together.
          </T>,
        ],
        [<T key="a">Last step: pick a folder and start chatting.</T>],
      ],
      sounds: ["", gt`So easy!`, "", gt`Let's go!`],
    },
  ];
}
