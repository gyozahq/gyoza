import { useQuery } from "@tanstack/react-query"

import { gyoza } from "@/lib/gyoza"

export const usePeople = (folder: string) => useQuery({ queryKey: ["people", folder], queryFn: () => gyoza.people(folder), staleTime: 60_000 })
