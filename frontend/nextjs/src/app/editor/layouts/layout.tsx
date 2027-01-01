import type { Metadata } from "next"
import type { ReactNode } from "react"

export const metadata: Metadata = { title: { default: "Layouts", template: "%s · Product Editor" } }

export default function Layout({ children }: { children: ReactNode }) {
  return children
}
