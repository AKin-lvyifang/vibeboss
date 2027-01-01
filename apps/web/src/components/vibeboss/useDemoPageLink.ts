import {
  type DemoNoteTarget,
  DemoNoteTarget as TargetSchema,
} from "@t3tools/contracts/vibebossDemo";
import {
  type DemoPagePoint,
  demoLocateMessage,
  demoTrackMessage,
  readDemoPageMessage,
} from "@t3tools/shared/vibebossDemoPage";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { createContext, type RefObject, useEffect, useEffectEvent, useRef, useState } from "react";

import { useOwnerWindow } from "~/lib/ownerWindow";
import { randomUUID } from "~/lib/utils";

/** Pages from before the script, and those too large to add it to, never answer. */
const ANSWER_MS = 300;

const decodeTarget = Schema.decodeUnknownOption(TargetSchema);

/** What the page's frame hands to the layer around it. */
export const DemoPageLinkContext = createContext<{
  readonly frame: RefObject<HTMLIFrameElement | null>;
  readonly onLoad: () => void;
} | null>(null);

export interface DemoPin extends DemoPagePoint {
  readonly text: string;
  readonly target?: DemoNoteTarget;
}

/** Percentages of the page's visible area, like a note's own position. */
type Places = "waiting" | "silent" | ReadonlyArray<DemoPagePoint | null>;

/**
 * Talks to a draft's page, which runs in an opaque origin: only the page knows what is at a point,
 * and where that went after scrolling or switching tabs.
 */
export function useDemoPageLink(pins: ReadonlyArray<DemoPin>, shown: boolean) {
  const view = useOwnerWindow();
  const frame = useRef<HTMLIFrameElement>(null);
  const asked = useRef(new Map<string, (target: DemoNoteTarget | undefined) => void>());
  const [places, setPlaces] = useState<Places>("waiting");
  const targets = pins.flatMap((pin) => (pin.target ? [pin.target] : []));
  const post = (message: unknown) => frame.current?.contentWindow?.postMessage(message, "*");
  const tracking = demoTrackMessage(shown ? targets : []);

  const onMessage = useEffectEvent((event: MessageEvent) => {
    const element = frame.current;
    if (element === null || event.source === null || event.source !== element.contentWindow) return;
    const message = readDemoPageMessage(event.data);
    if (message?.type === "ready") post(tracking);
    else if (message?.type === "located") {
      asked.current.get(message.id)?.(Option.getOrUndefined(decodeTarget(message.target)));
    } else if (message?.type === "places") {
      // A page out of sight is told to stop, and one reply can cross the next request.
      if (!shown || message.places.length !== targets.length) return;
      const { clientWidth, clientHeight } = element;
      setPlaces(
        message.places.map(
          (place) =>
            place && { x: (place.x / clientWidth) * 100, y: (place.y / clientHeight) * 100 },
        ),
      );
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the page answers with window messages.
  useEffect(() => {
    const listener = (event: MessageEvent) => onMessage(event);
    view.addEventListener("message", listener);
    return () => view.removeEventListener("message", listener);
  }, [view]);

  const tracked = JSON.stringify(tracking);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the page is another document, told which elements to follow.
  useEffect(() => {
    frame.current?.contentWindow?.postMessage(JSON.parse(tracked), "*");
  }, [tracked]);

  const onLoad = () => {
    post(tracking);
    setTimeout(
      () => setPlaces((current) => (current === "waiting" ? "silent" : current)),
      ANSWER_MS,
    );
  };

  /** What is at a point of the visible page, or nothing when the page does not say. */
  const locate = ({ x, y }: DemoPagePoint) =>
    new Promise<DemoNoteTarget | undefined>((resolve) => {
      const element = frame.current;
      if (element === null) {
        resolve(undefined);
        return;
      }
      const id = randomUUID();
      const answer = (target: DemoNoteTarget | undefined) => {
        clearTimeout(timer);
        asked.current.delete(id);
        resolve(target);
      };
      const timer = setTimeout(answer, ANSWER_MS);
      asked.current.set(id, answer);
      post(
        demoLocateMessage(id, {
          x: (x / 100) * element.clientWidth,
          y: (y / 100) * element.clientHeight,
        }),
      );
    });

  /** Each pin with its number and where it is now; null while its element is out of view. */
  const placed = pins.map((pin, index) => {
    const number = index + 1;
    const { x, y } = pin;
    if (!pin.target || places === "silent") return { number, text: pin.text, at: { x, y } };
    const order = pins.slice(0, index).filter((earlier) => earlier.target).length;
    const at = places === "waiting" ? null : places[order];
    // A note just added is where it was put until the page has looked for it.
    return { number, text: pin.text, at: at === undefined ? { x, y } : at };
  });
  return { link: { frame, onLoad }, locate, placed };
}
