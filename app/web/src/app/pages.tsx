import { Route, Routes } from "react-router"

import { InPane } from "@/app/pane-focus"
import { ROUTES } from "@/app/pages-routes"
import { HomePage } from "@/app/home-page"

/** Every page but a chat. A pane passes its own address as `at`. */
export function Pages({ at }: { at?: string }) {
  return (
    <InPane value={at !== undefined}>
      <Routes location={at}>
        {ROUTES.map(([path, Page]) => <Route key={path} path={path} element={<Page />} />)}
        <Route path="*" element={<HomePage />} />
      </Routes>
    </InPane>
  )
}
