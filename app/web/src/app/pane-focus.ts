import { createContext, useContext } from "react"

export const PaneFocus = createContext(true)
/** Whether a page is drawn in a pane, which has its own header and close. */
export const InPane = createContext(false)
export const PageAction = createContext<React.ReactNode>(null)
export const usePaneFocus = () => useContext(PaneFocus)
