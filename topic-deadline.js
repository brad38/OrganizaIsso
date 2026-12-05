// The final date of a linked activity is authoritative.
export function topicChoiceDeadline(topic, activity) {
  const values = topic?.activity_id && activity
    ? [activity.due_at || activity.due, ...(activity.additional_due_dates || [])]
    : [topic?.choice_due_at];
  const dates = values.filter(Boolean).map(value => new Date(value).getTime()).filter(Number.isFinite);
  return dates.length ? new Date(Math.max(...dates)).toISOString() : null;
}
export function topicChoiceClosed(topic, activity, now = Date.now()) {
  const deadline = topicChoiceDeadline(topic, activity);
  return !deadline || new Date(deadline).getTime() <= now;
}
