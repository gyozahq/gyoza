import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ArrowLeftIcon, ChevronDownIcon } from "lucide-react"
import { useState } from "react"
import { Link } from "react-router"
import { Streamdown } from "streamdown"

import { projectPath, threadPath } from "@/app/data"
import { Diff } from "@/app/diff"
import { parseDiff, readView, saveView, type FileDiff, type View } from "@/app/diff-model"
import { Page, Rows, Section } from "@/app/page"
import { Confirm } from "@/app/thread-panel"
import { WebLink } from "@/app/web-link"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@/components/ui/item"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { ago, gyoza, type PullDetail, type PullRequest } from "@/lib/gyoza"
import { RISK_WORDS, riskClass, sortByRisk, type Risk, type RiskOrder } from "@/lib/risk"
import { cn } from "@/lib/utils"

const GROUPS = [["ready", "Ready to merge"], ["attention", "Needs attention"], ["draft", "Draft"], ["merged", "Recently merged"]] as const
const CHECK_WORDS = { passing: "Checks passed", failing: "Checks failed", pending: "Checks running", none: "No checks" } as const
const FAILING = ["FAILURE", "ERROR", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE", "CANCELLED"]
const PASSING = ["SUCCESS", "NEUTRAL", "SKIPPED"]
const METHODS: Record<string, string> = { merge: "Merge commit", squash: "Squash and merge", rebase: "Rebase and merge" }

const sentence = (problem: unknown) => String(problem).replace(/^Error: /, "")
const keyOf = (pr: PullRequest) => `${pr.folder}|${pr.number}`
const checkClass = (state: PullRequest["checks_state"]) =>
  state === "failing" ? "text-destructive" : state === "pending" ? "text-wait" : state === "passing" ? "text-good" : "text-muted-foreground"
const stateClass = (state: string) => {
  const value = state.toUpperCase()
  return FAILING.includes(value) ? "text-destructive" : PASSING.includes(value) ? "text-good" : "text-wait"
}
const ORDERS: Record<RiskOrder, string> = { newest: "Newest first", risk: "Highest risk first" }
const ORDER_KEY = "gyoza.pulls.order"
const readOrder = (): RiskOrder => localStorage.getItem(ORDER_KEY) === "risk" ? "risk" : "newest"

function RiskTag({ risk }: { risk?: Risk }) {
  if (!risk) return null
  return <span className={riskClass(risk.tier)} title={risk.why.join(", ")}>{RISK_WORDS[risk.tier]}</span>
}

const ageOf = (pr: PullRequest) => ago(pr.state === "MERGED" && pr.merged ? pr.merged : pr.created)

function MethodPicker({ value, options, onChange }: { value: string; options: string[]; onChange: (method: string) => void }) {
  if (!options.length) return null
  if (options.length === 1) return <span className="text-xs text-muted-foreground">{METHODS[options[0]] ?? options[0]}</span>
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button type="button" variant="outline" size="sm" />}>
        {METHODS[value] ?? value} <ChevronDownIcon className="opacity-50" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        <DropdownMenuRadioGroup value={value} onValueChange={onChange}>
          {options.map((method) => <DropdownMenuRadioItem key={method} closeOnClick value={method}>{METHODS[method] ?? method}</DropdownMenuRadioItem>)}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function PullRow({ pr, active, onPick }: { pr: PullRequest; active: boolean; onPick: () => void }) {
  return (
    <Item size="sm" className={cn("flex-nowrap rounded-none text-left hover:bg-muted", active && "bg-muted")} render={<button type="button" onClick={onPick} />}>
      <ItemContent className="min-w-0 gap-1">
        <ItemTitle className="line-clamp-1 max-w-full font-normal">{pr.title}</ItemTitle>
        <ItemDescription className="line-clamp-none flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
          <span className="font-mono">{pr.repo}#{pr.number}</span>
          <span className={checkClass(pr.checks_state)}>{CHECK_WORDS[pr.checks_state]}</span>
          <RiskTag risk={pr.risk} />
          <span className="tabular-nums"><span className="text-good">+{pr.additions}</span> <span className="text-destructive">−{pr.deletions}</span></span>
          {pr.ticket ? <span className="text-muted-foreground">{pr.ticket}</span> : pr.thread ? <span className="text-muted-foreground">Thread</span> : null}
        </ItemDescription>
      </ItemContent>
      <ItemActions className="shrink-0 self-start text-xs text-muted-foreground tabular-nums">{ageOf(pr)}</ItemActions>
    </Item>
  )
}

function PullDetailView({ pr, onBack }: { pr: PullRequest; onBack: () => void }) {
  const queries = useQueryClient()
  const [tab, setTab] = useState<"overview" | "diff">("overview")
  const [view, setView] = useState<View>(readView)
  const [method, setMethod] = useState("")
  const detail = useQuery({
    queryKey: ["pull", pr.folder, pr.number],
    queryFn: () => gyoza.pull(pr.folder, pr.number),
    refetchInterval: 60_000,
    retry: false,
  })
  const data: PullDetail = detail.data ?? { ...pr, diff: "", comments: [], merge_methods: [] }
  const refresh = () => Promise.all([
    queries.invalidateQueries({ queryKey: ["pulls"] }),
    queries.invalidateQueries({ queryKey: ["pull", pr.folder, pr.number] }),
  ])
  const watch = useMutation({
    mutationFn: (on: boolean) => gyoza.prWatch(pr.thread, on),
    onSettled: refresh,
  })
  const review = useMutation({
    mutationFn: () => gyoza.reviewPull(pr.folder, pr.number),
    onSettled: refresh,
  })
  const merge = useMutation({
    mutationFn: (choice: string) => gyoza.mergePull(pr.folder, pr.number, data.sha, choice),
    onSettled: refresh,
  })
  const methods = data.merge_methods ?? []
  const picked = method && methods.includes(method) ? method : methods[0] ?? ""
  const open = data.state === "OPEN"
  const canMerge = open && !data.draft && data.mergeable !== "CONFLICTING" && data.merge_state !== "DIRTY" && !!data.sha && !!picked
  const problem = watch.error || review.error || merge.error || detail.error
  const sentenceError = sentence(problem)
  const diffs = data.diff ? parseDiff(data.diff) : new Map<string, FileDiff>()
  const pickView = (next: View) => { saveView(next); setView(next) }

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <div className="flex items-start gap-2">
        <Button variant="ghost" size="icon-sm" className="mt-0.5 md:hidden" aria-label="Back to pull requests" onClick={onBack}><ArrowLeftIcon /></Button>
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="text-xl leading-snug font-semibold tracking-tight"><WebLink href={data.url}>{data.title}</WebLink></h2>
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
            <span className="font-mono">{data.repo}#{data.number}</span>
            <span>{data.state === "MERGED" ? "Merged" : data.draft ? "Draft" : "Open"}</span>
            {data.risk && <span><RiskTag risk={data.risk} /> · {data.risk.why.join(", ")}</span>}
            <span className="tabular-nums"><span className="text-good">+{data.additions}</span> <span className="text-destructive">−{data.deletions}</span></span>
            {data.ticket && <Link to={`${projectPath(data.folder)}?ticket=${encodeURIComponent(data.ticket)}`} className="underline underline-offset-4">{data.ticket}</Link>}
            {data.thread && !data.ticket && <span>Thread</span>}
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {open && (
          <>
            <Confirm title={`Review pull request #${data.number}?`}
              about={`Gyoza joins #${data.number} into ${data.base} in a temporary copy, runs the checks and the real flow, and pushes to ${data.base} if it passes. If it fails, it files a fix ticket with the review notes.`}
              yes="Start review" onYes={() => review.mutate()}>
              <Button size="sm" variant="outline" disabled={review.isPending}>{review.isPending ? <><Spinner /> Reviewing…</> : "Review"}</Button>
            </Confirm>
            <Button size="sm" variant={data.watching ? "secondary" : "outline"} disabled={!data.thread || watch.isPending}
              title={!data.thread ? "Watch sends new failures and comments to a thread that owns this pull request." : undefined}
              onClick={() => watch.mutate(!data.watching)}>{data.watching ? "Watching" : "Watch"}</Button>
            <MethodPicker value={picked} options={methods} onChange={setMethod} />
            <Confirm title={`Merge pull request #${data.number}?`}
              about={`GitHub merges #${data.number} into ${data.base} with the ${METHODS[picked]?.toLowerCase() ?? picked} method. It refuses if the head changed from ${data.sha.slice(0, 9)}.`}
              yes="Merge" onYes={() => merge.mutate(picked)}>
              <Button size="sm" disabled={!canMerge || merge.isPending}>{merge.isPending ? <><Spinner /> Merging…</> : "Merge"}</Button>
            </Confirm>
          </>
        )}
        {data.thread && <Button size="sm" variant="outline" nativeButton={false} render={<Link to={threadPath({ id: data.thread })} />}>Open thread</Button>}
      </div>
      {open && <p className="text-xs text-muted-foreground">Review joins this pull request into its base and pushes if it passes. Merge runs on your Mac. {!data.thread && "Watch needs a thread on this pull request."}</p>}
      {problem && <p role="alert" className="text-sm text-destructive">{sentenceError}</p>}
      {review.data && !review.isPending && <p className="text-sm text-good">Review passed and pushed #{data.number}.</p>}
      {merge.data && !merge.isPending && <p className="text-sm text-good">Merged #{data.number}.</p>}

      <Tabs value={tab} onValueChange={(next) => setTab(next === "diff" ? "diff" : "overview")} className="gap-3">
        <TabsList>
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="diff">Diff</TabsTrigger>
        </TabsList>
        <TabsContent value="overview" className="flex flex-col gap-5">
          <Section title="Description">
            {data.body.trim() ? <Streamdown className="text-[0.9375rem] leading-relaxed">{data.body}</Streamdown> : <p className="text-sm text-muted-foreground">No description.</p>}
          </Section>
          <Section title={`Checks · ${data.checks.length}`}>
            {data.checks.length ? (
              <Rows>
                {data.checks.map((check, i) => (
                  <div key={i} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
                    <WebLink href={check.url}>{check.name}</WebLink>
                    <span className={cn("text-xs", stateClass(check.state))}>{check.state}</span>
                  </div>
                ))}
              </Rows>
            ) : <p className="text-sm text-muted-foreground">No checks.</p>}
          </Section>
          <Section title={`Review comments · ${data.comments.length}`}>
            {data.comments.length ? (
              <div className="flex flex-col gap-2">
                {data.comments.map((comment, i) => (
                  <div key={i} className="wrap-anywhere rounded-xl border bg-card px-3 py-2 text-sm whitespace-pre-wrap">
                    <WebLink href={comment.url}>{comment.text}</WebLink>
                  </div>
                ))}
              </div>
            ) : <p className="text-sm text-muted-foreground">No review comments.</p>}
          </Section>
        </TabsContent>
        <TabsContent value="diff" className="flex flex-col gap-3">
          {detail.isPending ? <Skeleton className="h-40" /> : !diffs.size ? <p className="text-sm text-muted-foreground">No lines changed.</p> : (
            <>
              <Tabs value={view} onValueChange={(next) => pickView(next === "split" ? "split" : "unified")}>
                <TabsList>
                  <TabsTrigger value="unified">Unified</TabsTrigger>
                  <TabsTrigger value="split">Side by side</TabsTrigger>
                </TabsList>
              </Tabs>
              {[...diffs].map(([name, file]) => (
                <section key={name} className="overflow-hidden rounded-xl border bg-card">
                  <div className="flex items-center gap-2 border-b px-3 py-2 font-mono text-xs">
                    <span className="min-w-0 flex-1 truncate">{name}</span>
                    <span className="text-good">+{file.added}</span>
                    <span className="text-destructive">−{file.removed}</span>
                  </div>
                  <Diff file={name} diff={file} notes={[]} onNote={() => {}} view={view} />
                </section>
              ))}
            </>
          )}
        </TabsContent>
      </Tabs>
    </div>
  )
}

/** Every open and recently merged pull request across projects, with review, watch and merge. */
export function PullsPage() {
  const pulls = useQuery({ queryKey: ["pulls"], queryFn: gyoza.pulls, refetchInterval: 60_000, retry: 1 })
  const [picked, setPicked] = useState("")
  const [order, setOrder] = useState<RiskOrder>(readOrder)
  const items = sortByRisk(pulls.data ?? [], order)
  const pickOrder = (next: string) => {
    const value: RiskOrder = next === "risk" ? "risk" : "newest"
    localStorage.setItem(ORDER_KEY, value)
    setOrder(value)
  }
  if (picked && pulls.data && !items.some((pr) => keyOf(pr) === picked)) setPicked("")
  const pickedPr = items.find((pr) => keyOf(pr) === picked)
  const detailPr = pickedPr ?? (picked ? undefined : items[0])

  const pick = (pr: PullRequest) => {
    setPicked(keyOf(pr))
    if (matchMedia("(max-width: 767px)").matches) document.querySelector("[data-page]")?.scrollTo(0, 0)
  }

  return (
    <Page title="Pull requests" about="Open and recently merged pull requests from your projects." wide
      action={!!items.length && (
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button type="button" variant="outline" size="sm" aria-label="Sort pull requests" />}>
            {ORDERS[order]} <ChevronDownIcon className="opacity-50" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            <DropdownMenuRadioGroup value={order} onValueChange={pickOrder}>
              {(Object.keys(ORDERS) as RiskOrder[]).map((key) => <DropdownMenuRadioItem key={key} closeOnClick value={key}>{ORDERS[key]}</DropdownMenuRadioItem>)}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      )}>
      {pulls.isPending ? <div className="flex flex-col gap-2"><Skeleton className="h-16" /><Skeleton className="h-16" /><Skeleton className="h-16" /></div>
        : pulls.isError ? <p role="alert" className="text-sm text-destructive">Could not read pull requests. {sentence(pulls.error)}</p>
          : !items.length ? (
            <Empty className="border">
              <EmptyHeader><EmptyTitle>No pull requests</EmptyTitle>
                <EmptyDescription>Open pull requests in projects with a GitHub remote show here.</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <div className="grid gap-6 md:grid-cols-[minmax(0,23rem)_minmax(0,1fr)] md:items-start">
              <div className={cn("flex min-w-0 flex-col gap-5", pickedPr && "max-md:hidden")}>
                {GROUPS.map(([key, title]) => {
                  const list = items.filter((pr) => pr.group === key)
                  if (!list.length) return null
                  return (
                    <Section key={key} title={`${title} · ${list.length}`}>
                      <Rows>
                        {list.map((pr) => <PullRow key={keyOf(pr)} pr={pr} active={keyOf(pr) === picked} onPick={() => pick(pr)} />)}
                      </Rows>
                    </Section>
                  )
                })}
              </div>
              {detailPr && (
                <div className={cn("min-w-0 rounded-2xl border bg-card p-4 md:p-5 max-md:border-0 max-md:bg-transparent max-md:p-0", !pickedPr && "max-md:hidden")}>
                  <PullDetailView key={keyOf(detailPr)} pr={detailPr} onBack={() => setPicked("")} />
                </div>
              )}
            </div>
          )}
    </Page>
  )
}
