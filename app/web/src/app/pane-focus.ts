import { createContext, useContext } from "react"

export const PaneFocus = createContext(true)
export const usePaneFocus = () => useContext(PaneFocus)
