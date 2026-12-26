import { CheckIcon, ChevronDownIcon, FolderIcon, FolderPlusIcon, MessageCircleIcon, SparklesIcon } from "lucide-react"

import { isLoose, projectName, useProjects } from "@/app/data"
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { InputGroupButton } from "@/components/ui/input-group"

export const AUTO = "auto" // Gyoza reads the message and picks

/** Which project a chat belongs to. Without `onAdd` it only moves a chat between projects. */
export function ProjectPicker({ value, onPick, onAdd }: { value: string; onPick: (path: string) => void; onAdd?: () => void }) {
  const projects = useProjects().data?.filter((p) => !isLoose(p.path)) ?? []
  const loose = value !== AUTO && isLoose(value)
  const Icon = value === AUTO ? SparklesIcon : loose ? MessageCircleIcon : FolderIcon
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<InputGroupButton size="sm" variant="ghost" aria-label="Project" />}>
        <Icon /> {value === AUTO ? "Auto" : projectName(value)} <ChevronDownIcon className="opacity-50" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-80 w-64">
        <DropdownMenuGroup>
          {onAdd && (
            <DropdownMenuItem onClick={() => onPick(AUTO)}>
              <SparklesIcon /> <span className="flex flex-col">Auto<span className="text-xs text-muted-foreground">Gyoza picks from what you write</span></span>
              {value === AUTO && <CheckIcon className="ml-auto" />}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onClick={() => onPick("")}><MessageCircleIcon /> No project {loose && <CheckIcon className="ml-auto" />}</DropdownMenuItem>
          <DropdownMenuSeparator />
          {projects.map((p) => (
            <DropdownMenuItem key={p.path} onClick={() => onPick(p.path)}>
              <FolderIcon /> <span className="truncate">{p.name}</span> {p.path === value && <CheckIcon className="ml-auto" />}
            </DropdownMenuItem>
          ))}
          {onAdd && <><DropdownMenuSeparator /><DropdownMenuItem onClick={onAdd}><FolderPlusIcon /> Add a folder</DropdownMenuItem></>}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
