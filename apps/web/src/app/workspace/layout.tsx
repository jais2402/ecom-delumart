import type { Metadata } from "next";
import type { ReactNode } from "react";
import { WorkspaceShell } from "../_components/workspace/WorkspaceShell";

/** The worker's workspace: an empty client shell, loaded in the browser for the signed-in worker. */
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Team workspace", robots: { index: false } };

export default function WorkspaceLayout({ children }: { children: ReactNode }) {
  return <WorkspaceShell>{children}</WorkspaceShell>;
}
