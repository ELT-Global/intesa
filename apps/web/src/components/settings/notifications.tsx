import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Bell } from "lucide-react"
import { Button } from "@/components/ui/button"
import { FormError } from "@/components/ui/field"
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel"
import { type PushStatus, pushStatus, sendTestPush, turnOffPush, turnOnPush } from "@/lib/push"

const statusKey = ["push-status"] as const

const EXPLAIN =
  "Get a notification on this device for direct messages, mentions and tasks assigned to you, while Intesa is in the background or closed."

const UNAVAILABLE: Partial<Record<PushStatus, string>> = {
  unsupported: "This browser can't show notifications from Intesa.",
  "install-first":
    "On iPhone and iPad, add Intesa to your Home Screen first (Share, then Add to Home Screen), and turn notifications on from there.",
  denied:
    "Notifications are blocked for this site. Allow them in your browser's site settings, then come back here.",
}

/** Push notifications for this browser (ADR 0039). Each device is turned on separately. */
export function NotificationsPanel() {
  const qc = useQueryClient()
  const status = useQuery({ queryKey: statusKey, queryFn: pushStatus })
  const refresh = () => qc.invalidateQueries({ queryKey: statusKey })
  const turnOn = useMutation({ mutationFn: turnOnPush, onSettled: refresh })
  const turnOff = useMutation({ mutationFn: turnOffPush, onSettled: refresh })
  const test = useMutation({ mutationFn: sendTestPush })

  const current = status.data
  const unavailable = current ? UNAVAILABLE[current] : undefined
  return (
    <Panel>
      <PanelHeader
        icon={<Bell />}
        title="Notifications"
        note={current === "on" ? "On" : undefined}
      />
      <PanelBody className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{unavailable ?? EXPLAIN}</p>
        <FormError
          message={turnOn.error?.message ?? turnOff.error?.message ?? test.error?.message}
        />
        {test.data === false && (
          <FormError message="The test notification could not be sent. Turn notifications off and on again." />
        )}
        {current === "off" && (
          <Button size="sm" pending={turnOn.isPending} onClick={() => turnOn.mutate()}>
            Turn on for this device
          </Button>
        )}
        {current === "on" && (
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              pending={test.isPending}
              onClick={() => test.mutate()}
            >
              Send a test notification
            </Button>
            <Button
              size="sm"
              variant="ghost"
              pending={turnOff.isPending}
              onClick={() => turnOff.mutate()}
            >
              Turn off
            </Button>
          </div>
        )}
      </PanelBody>
    </Panel>
  )
}
