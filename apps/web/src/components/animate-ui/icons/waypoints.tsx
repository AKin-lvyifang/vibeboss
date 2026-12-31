"use client";

import { motion, type Variants } from "motion/react";

import {
  getVariants,
  IconWrapper,
  type IconProps,
  useAnimateIconContext,
} from "@animate-ui/react/icons";

type WaypointsProps = IconProps<keyof typeof animations>;

const animations = {
  default: {
    group: {
      initial: { y: 0 },
      animate: { y: [0, -2, 0], transition: { duration: 0.42, ease: "easeInOut" } },
    },
  } satisfies Record<string, Variants>,
} as const;

function IconComponent({ size, ...props }: WaypointsProps) {
  const { controls } = useAnimateIconContext();
  const variants = getVariants(animations);

  return (
    <motion.svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
      variants={variants.group ?? {}}
      initial="initial"
      animate={controls ?? "initial"}
    >
      <path d="m10.586 5.414-5.172 5.172" />
      <path d="m18.586 13.414-5.172 5.172" />
      <path d="M6 12h12" />
      <circle cx="12" cy="20" r="2" />
      <circle cx="12" cy="4" r="2" />
      <circle cx="20" cy="12" r="2" />
      <circle cx="4" cy="12" r="2" />
    </motion.svg>
  );
}

function Waypoints(props: WaypointsProps) {
  return <IconWrapper icon={IconComponent} {...props} />;
}

export { Waypoints as WaypointsIcon };
