import type { Metadata } from "next";
import { HandleScreen } from "./HandleScreen";

export const metadata: Metadata = { title: "Choose your username" };

export default function Page() {
  return <HandleScreen />;
}
