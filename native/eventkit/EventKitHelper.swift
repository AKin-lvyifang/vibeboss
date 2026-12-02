// VibeBoss: reads the Mac's calendars and reminders through EventKit and prints JSON.
// Commands:
//   events <fromISO> <toISO>        events in the range, from every calendar
//   accounts                         how many calendar accounts (Exchange, iCloud, CalDAV) are set up
//   reminders                        incomplete reminders, plus ones completed in the last 7 days
//   complete <reminderId> <true|false>
// Exit codes: 0 ok, 3 access denied, 1 other failure.
import EventKit
import Foundation

let store = EKEventStore()
let iso = ISO8601DateFormatter()
iso.formatOptions = [.withInternetDateTime]

func emit(_ value: Any) {
  let data = try! JSONSerialization.data(withJSONObject: value, options: [])
  FileHandle.standardOutput.write(data)
  FileHandle.standardOutput.write("\n".data(using: .utf8)!)
}

func fail(_ message: String, code: Int32 = 1) -> Never {
  FileHandle.standardError.write("\(message)\n".data(using: .utf8)!)
  exit(code)
}

func requestAccess(_ type: EKEntityType) -> Bool {
  let semaphore = DispatchSemaphore(value: 0)
  var granted = false
  let done: (Bool, Error?) -> Void = { ok, _ in
    granted = ok
    semaphore.signal()
  }
  if #available(macOS 14.0, *) {
    if type == .event { store.requestFullAccessToEvents(completion: done) }
    else { store.requestFullAccessToReminders(completion: done) }
  } else {
    store.requestAccess(to: type, completion: done)
  }
  semaphore.wait()
  return granted
}

func clip(_ text: String?, _ max: Int) -> String {
  guard let text = text else { return "" }
  return text.count > max ? String(text.prefix(max)) : text
}

func listEvents(from: Date, to: Date) {
  guard requestAccess(.event) else { fail("calendar access denied", code: 3) }
  let predicate = store.predicateForEvents(withStart: from, end: to, calendars: nil)
  let events = store.events(matching: predicate).map { event -> [String: Any] in
    var row: [String: Any] = [
      "id": event.calendarItemIdentifier + "@" + iso.string(from: event.startDate),
      "title": event.title ?? "",
      "start": iso.string(from: event.startDate),
      "end": iso.string(from: event.endDate),
      "allDay": event.isAllDay,
      "location": event.location ?? "",
      "calendar": event.calendar?.title ?? "",
      "notes": clip(event.notes, 2000),
      "url": event.url?.absoluteString ?? "",
      "attendees": event.attendees?.count ?? 0,
      "organizer": event.organizer?.name ?? "",
      "canceled": event.status == .canceled,
    ]
    if let me = event.attendees?.first(where: { $0.isCurrentUser }) {
      row["myStatus"] = me.participantStatus == .declined ? "declined"
        : me.participantStatus == .accepted ? "accepted"
        : me.participantStatus == .tentative ? "tentative" : "pending"
    }
    return row
  }
  emit(events)
}

/// Counts the accounts that sync event calendars. Local, subscribed and birthday calendars are
/// on every Mac, so they do not show that the user's work calendar is connected.
func countAccounts() {
  guard requestAccess(.event) else { fail("calendar access denied", code: 3) }
  let accounts = store.sources.filter { source in
    (source.sourceType == .exchange || source.sourceType == .calDAV || source.sourceType == .mobileMe)
      && !source.calendars(for: .event).isEmpty
  }
  emit(["accounts": accounts.count])
}

func listReminders() {
  guard requestAccess(.reminder) else { fail("reminders access denied", code: 3) }
  let weekAgo = Date().addingTimeInterval(-7 * 86400)
  let open = store.predicateForIncompleteReminders(withDueDateStarting: nil, ending: nil, calendars: nil)
  let recent = store.predicateForCompletedReminders(withCompletionDateStarting: weekAgo, ending: nil, calendars: nil)
  var rows: [[String: Any]] = []
  let group = DispatchGroup()
  let lock = NSLock()
  for predicate in [open, recent] {
    group.enter()
    store.fetchReminders(matching: predicate) { reminders in
      let mapped = (reminders ?? []).map { reminder -> [String: Any] in
        var row: [String: Any] = [
          "id": reminder.calendarItemIdentifier,
          "title": reminder.title ?? "",
          "list": reminder.calendar?.title ?? "",
          "notes": clip(reminder.notes, 1000),
          "done": reminder.isCompleted,
          "priority": reminder.priority,
        ]
        if let due = reminder.dueDateComponents, let date = Calendar.current.date(from: due) {
          row["due"] = iso.string(from: date)
          row["dueHasTime"] = due.hour != nil
        }
        if let created = reminder.creationDate { row["created"] = iso.string(from: created) }
        return row
      }
      lock.lock(); rows.append(contentsOf: mapped); lock.unlock()
      group.leave()
    }
  }
  group.wait()
  emit(rows)
}

func complete(_ id: String, _ done: Bool) {
  guard requestAccess(.reminder) else { fail("reminders access denied", code: 3) }
  guard let reminder = store.calendarItem(withIdentifier: id) as? EKReminder else { fail("reminder not found") }
  reminder.isCompleted = done
  do { try store.save(reminder, commit: true) } catch { fail("save failed: \(error)") }
  emit(["ok": true])
}

let args = CommandLine.arguments
switch args.count > 1 ? args[1] : "" {
case "events":
  guard args.count >= 4, let from = iso.date(from: args[2]), let to = iso.date(from: args[3]) else {
    fail("usage: events <fromISO> <toISO>")
  }
  listEvents(from: from, to: to)
case "accounts":
  countAccounts()
case "reminders":
  listReminders()
case "complete":
  guard args.count >= 4 else { fail("usage: complete <id> <true|false>") }
  complete(args[2], args[3] == "true")
default:
  fail("usage: events <from> <to> | accounts | reminders | complete <id> <true|false>")
}
