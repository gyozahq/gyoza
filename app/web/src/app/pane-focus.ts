import { createContext, useContext } from "react"

export const PaneFocus = createContext(true)
export const PageAction = createContext<React.ReactNode>(null)
export const usePaneFocus = () => useContext(PaneFocus)
