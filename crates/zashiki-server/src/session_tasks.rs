//! The task list Claude keeps for a Claude Session, for the session tasks popover. Claude Code keeps it
//! through tool calls: `TaskCreate` and `TaskUpdate` add and change one task, and the older `TodoWrite`
//! replaces the whole list. A call counts once its result came back without an error. Only the content
//! string is parsed here; reading the transcript is `claude_projects`' job.

use std::collections::HashMap;

use serde_json::Value;

use crate::protocol::{SessionTask, SessionTaskStatus};

const CREATE_TOOL: &str = "TaskCreate";
const UPDATE_TOOL: &str = "TaskUpdate";
const TODO_WRITE_TOOL: &str = "TodoWrite";
const DELETED_STATUS: &str = "deleted";

enum StatusChange {
    Set(SessionTaskStatus),
    Delete,
}

enum TaskCall {
    Create {
        subject: Option<String>,
        active_form: Option<String>,
    },
    Update {
        task_id: String,
        subject: Option<String>,
        active_form: Option<String>,
        status: Option<StatusChange>,
    },
    Replace(Vec<SessionTask>),
}

/// The task list as the transcript last left it, in the order the tasks were created.
pub fn session_tasks(jsonl: &str) -> Vec<SessionTask> {
    let mut tasks: Vec<SessionTask> = Vec::new();
    let mut calls: HashMap<String, TaskCall> = HashMap::new();
    for line in jsonl.lines() {
        if !can_change_tasks(line, !calls.is_empty()) {
            continue;
        }
        let Some(entry) = main_entry(line) else {
            continue;
        };
        match entry.get("type").and_then(Value::as_str) {
            Some("assistant") => remember_calls(&entry, &mut calls),
            Some("user") => apply_results(&entry, &mut calls, &mut tasks),
            _ => {}
        }
    }
    tasks
}

/// Whether a line may hold a task tool call or a result for a call still waiting for one, checked on
/// the raw text so the many other lines of a long transcript are not parsed on every poll.
fn can_change_tasks(line: &str, awaiting_results: bool) -> bool {
    let task_call = line.contains("\"tool_use\"")
        && [CREATE_TOOL, UPDATE_TOOL, TODO_WRITE_TOOL].iter().any(|tool| line.contains(tool));
    task_call || (awaiting_results && line.contains("\"tool_result\""))
}

fn main_entry(line: &str) -> Option<Value> {
    let entry = serde_json::from_str::<Value>(line).ok()?;
    let flagged = |flag: &str| entry.get(flag).and_then(Value::as_bool) == Some(true);
    if flagged("isSidechain") || flagged("isMeta") || flagged("isCompactSummary") {
        return None;
    }
    Some(entry)
}

fn content_items(entry: &Value) -> &[Value] {
    entry
        .get("message")
        .and_then(|m| m.get("content"))
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice)
}

fn remember_calls(entry: &Value, calls: &mut HashMap<String, TaskCall>) {
    for item in content_items(entry) {
        if item.get("type").and_then(Value::as_str) != Some("tool_use") {
            continue;
        }
        let Some(id) = item.get("id").and_then(Value::as_str) else {
            continue;
        };
        let input = item.get("input").unwrap_or(&Value::Null);
        let call = match item.get("name").and_then(Value::as_str) {
            Some(CREATE_TOOL) => Some(TaskCall::Create {
                subject: text_field(input, "subject"),
                active_form: text_field(input, "activeForm"),
            }),
            Some(UPDATE_TOOL) => id_field(input, "taskId").map(|task_id| TaskCall::Update {
                task_id,
                subject: text_field(input, "subject"),
                active_form: text_field(input, "activeForm"),
                status: input.get("status").and_then(Value::as_str).map(status_change),
            }),
            Some(TODO_WRITE_TOOL) => input
                .get("todos")
                .and_then(Value::as_array)
                .map(|todos| TaskCall::Replace(todo_tasks(todos))),
            _ => None,
        };
        if let Some(call) = call {
            calls.insert(id.to_string(), call);
        }
    }
}

fn apply_results(entry: &Value, calls: &mut HashMap<String, TaskCall>, tasks: &mut Vec<SessionTask>) {
    let results: Vec<&Value> = content_items(entry)
        .iter()
        .filter(|item| item.get("type").and_then(Value::as_str) == Some("tool_result"))
        .collect();
    let line_task = if results.len() == 1 {
        entry.get("toolUseResult").and_then(|r| r.get("task"))
    } else {
        None
    };
    for result in results {
        let Some(call) = result
            .get("tool_use_id")
            .and_then(Value::as_str)
            .and_then(|id| calls.remove(id))
        else {
            continue;
        };
        if result.get("is_error").and_then(Value::as_bool) == Some(true) {
            continue;
        }
        match call {
            TaskCall::Create { subject, active_form } => {
                let id = line_task
                    .and_then(|task| id_field(task, "id"))
                    .or_else(|| created_task_id(&result_text(result)));
                let subject = subject.or_else(|| line_task.and_then(|task| text_field(task, "subject")));
                if let (Some(id), Some(subject)) = (id, subject) {
                    tasks.retain(|task| task.id != id);
                    tasks.push(SessionTask { id, subject, active_form, status: SessionTaskStatus::Pending });
                }
            }
            TaskCall::Update { task_id, subject, active_form, status } => {
                let Some(position) = tasks.iter().position(|task| task.id == task_id) else {
                    continue;
                };
                if let Some(StatusChange::Delete) = status {
                    tasks.remove(position);
                    continue;
                }
                let task = &mut tasks[position];
                if let Some(subject) = subject {
                    task.subject = subject;
                }
                if active_form.is_some() {
                    task.active_form = active_form;
                }
                if let Some(StatusChange::Set(status)) = status {
                    task.status = status;
                }
            }
            TaskCall::Replace(replacement) => *tasks = replacement,
        }
    }
}

fn todo_tasks(todos: &[Value]) -> Vec<SessionTask> {
    todos
        .iter()
        .enumerate()
        .filter_map(|(index, todo)| {
            let subject = text_field(todo, "content")?;
            let status = match todo.get("status").and_then(Value::as_str).map(status_change) {
                Some(StatusChange::Delete) => return None,
                Some(StatusChange::Set(status)) => status,
                None => SessionTaskStatus::Pending,
            };
            Some(SessionTask {
                id: format!("todo-{}", index + 1),
                subject,
                active_form: text_field(todo, "activeForm"),
                status,
            })
        })
        .collect()
}

/// A status this parser does not know, from a newer Claude Code, counts as not yet done.
fn status_change(status: &str) -> StatusChange {
    match status {
        DELETED_STATUS => StatusChange::Delete,
        "in_progress" => StatusChange::Set(SessionTaskStatus::InProgress),
        "completed" => StatusChange::Set(SessionTaskStatus::Completed),
        _ => StatusChange::Set(SessionTaskStatus::Pending),
    }
}

fn text_field(value: &Value, field: &str) -> Option<String> {
    value
        .get(field)
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty())
        .map(str::to_string)
}

/// A task id, written as a string or a number.
fn id_field(value: &Value, field: &str) -> Option<String> {
    match value.get(field)? {
        Value::String(id) if !id.is_empty() => Some(id.clone()),
        Value::Number(id) => Some(id.to_string()),
        _ => None,
    }
}

fn result_text(result: &Value) -> String {
    match result.get("content") {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Array(items)) => items
            .iter()
            .filter_map(|item| item.get("text").and_then(Value::as_str))
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

/// The id in a `TaskCreate` result such as "Task #3 created successfully: …".
fn created_task_id(text: &str) -> Option<String> {
    let (_, rest) = text.split_once("Task #")?;
    let end = rest.find(char::is_whitespace)?;
    let (id, after) = rest.split_at(end);
    (!id.is_empty() && after.starts_with(" created")).then(|| id.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn tool_use(id: &str, name: &str, input: Value) -> String {
        json!({"type": "assistant", "message": {"content": [
            {"type": "tool_use", "id": id, "name": name, "input": input}
        ]}})
        .to_string()
    }

    fn tool_result(id: &str, text: &str, tool_use_result: Value) -> String {
        json!({"type": "user", "toolUseResult": tool_use_result, "message": {"content": [
            {"type": "tool_result", "tool_use_id": id, "content": text}
        ]}})
        .to_string()
    }

    fn create(call: &str, task_id: &str, subject: &str) -> [String; 2] {
        [
            tool_use(call, CREATE_TOOL, json!({"subject": subject, "description": "d", "activeForm": format!("{subject}ing")})),
            tool_result(
                call,
                &format!("Task #{task_id} created successfully: {subject}"),
                json!({"task": {"id": task_id, "subject": subject}}),
            ),
        ]
    }

    fn update(call: &str, input: Value) -> [String; 2] {
        [
            tool_use(call, UPDATE_TOOL, input),
            tool_result(call, "Updated task", json!({"success": true})),
        ]
    }

    fn tasks_of(lines: &[String]) -> Vec<SessionTask> {
        session_tasks(&lines.join("\n"))
    }

    fn summary(tasks: &[SessionTask]) -> Vec<(&str, &str, SessionTaskStatus)> {
        tasks.iter().map(|t| (t.id.as_str(), t.subject.as_str(), t.status)).collect()
    }

    use SessionTaskStatus::{Completed, InProgress, Pending};

    #[test]
    fn created_tasks_start_pending_and_follow_their_updates_in_creation_order() {
        let tasks = tasks_of(&[
            create("c1", "1", "Read").as_slice(),
            &create("c2", "2", "Write"),
            &create("c3", "3", "Test"),
            &update("u1", json!({"taskId": "1", "status": "in_progress"})),
            &update("u2", json!({"taskId": "1", "status": "completed"})),
            &update("u3", json!({"taskId": "2", "status": "in_progress", "subject": "Write it", "activeForm": "Writing it"})),
        ]
        .concat());
        assert_eq!(
            summary(&tasks),
            vec![("1", "Read", Completed), ("2", "Write it", InProgress), ("3", "Test", Pending)]
        );
        assert_eq!(tasks[0].active_form.as_deref(), Some("Reading"));
        assert_eq!(tasks[1].active_form.as_deref(), Some("Writing it"));
    }

    #[test]
    fn an_update_of_an_unknown_task_is_ignored() {
        let tasks = tasks_of(&[
            create("c1", "1", "Read").as_slice(),
            &update("u1", json!({"taskId": "9", "status": "completed"})),
            &update("u2", json!({"status": "completed"})),
        ]
        .concat());
        assert_eq!(summary(&tasks), vec![("1", "Read", Pending)]);
    }

    #[test]
    fn a_call_whose_result_is_an_error_or_missing_is_ignored() {
        let failed = json!({"type": "user", "message": {"content": [
            {"type": "tool_result", "tool_use_id": "u1", "content": "No task found", "is_error": true}
        ]}})
        .to_string();
        let tasks = tasks_of(&[
            create("c1", "1", "Read").as_slice(),
            &[tool_use("u1", UPDATE_TOOL, json!({"taskId": "1", "status": "completed"})), failed],
            &[tool_use("c2", CREATE_TOOL, json!({"subject": "Pending call"}))],
        ]
        .concat());
        assert_eq!(summary(&tasks), vec![("1", "Read", Pending)]);
    }

    #[test]
    fn the_created_id_falls_back_to_the_result_text() {
        let tasks = tasks_of(&[
            tool_use("c1", CREATE_TOOL, json!({"subject": "Read"})),
            tool_result("c1", "Task #4 created successfully: Read", Value::Null),
            tool_use("c2", CREATE_TOOL, json!({"subject": "Lost"})),
            tool_result("c2", "Something else", Value::Null),
            tool_use("c3", CREATE_TOOL, json!({"subject": "Numbered"})),
            tool_result("c3", "", json!({"task": {"id": 5}})),
        ]);
        assert_eq!(summary(&tasks), vec![("4", "Read", Pending), ("5", "Numbered", Pending)]);
        assert_eq!(tasks[0].active_form, None);
    }

    #[test]
    fn the_result_text_may_be_a_list_of_text_blocks() {
        let result = json!({"type": "user", "message": {"content": [
            {"type": "tool_result", "tool_use_id": "c1", "content": [{"type": "text", "text": "Task #7 created successfully: Read"}]}
        ]}})
        .to_string();
        let tasks = tasks_of(&[tool_use("c1", CREATE_TOOL, json!({"subject": "Read"})), result]);
        assert_eq!(summary(&tasks), vec![("7", "Read", Pending)]);
    }

    #[test]
    fn a_deleted_task_is_removed() {
        let tasks = tasks_of(&[
            create("c1", "1", "Read").as_slice(),
            &create("c2", "2", "Write"),
            &update("u1", json!({"taskId": "1", "status": "deleted"})),
        ]
        .concat());
        assert_eq!(summary(&tasks), vec![("2", "Write", Pending)]);
    }

    #[test]
    fn a_status_from_a_newer_claude_code_counts_as_pending() {
        let tasks = tasks_of(&[
            create("c1", "1", "Read").as_slice(),
            &update("u1", json!({"taskId": "1", "status": "in_progress"})),
            &update("u2", json!({"taskId": "1", "status": "blocked"})),
        ]
        .concat());
        assert_eq!(summary(&tasks), vec![("1", "Read", Pending)]);
    }

    fn todo_write(call: &str, todos: Value) -> [String; 2] {
        [
            tool_use(call, TODO_WRITE_TOOL, json!({"todos": todos})),
            tool_result(call, "Todos have been modified successfully", Value::Null),
        ]
    }

    #[test]
    fn a_todo_write_replaces_the_whole_list() {
        let tasks = tasks_of(&[
            todo_write("w1", json!([
                {"content": "Old", "status": "pending", "activeForm": "Doing old"},
            ]))
            .as_slice(),
            &todo_write("w2", json!([
                {"content": "Read", "status": "completed", "activeForm": "Reading"},
                {"content": "Write", "status": "in_progress", "activeForm": "Writing"},
                {"status": "pending"},
                {"content": "Test", "status": "pending"},
            ])),
        ]
        .concat());
        assert_eq!(
            summary(&tasks),
            vec![("todo-1", "Read", Completed), ("todo-2", "Write", InProgress), ("todo-4", "Test", Pending)]
        );
        assert_eq!(tasks[1].active_form.as_deref(), Some("Writing"));
    }

    #[test]
    fn the_most_recent_kind_of_write_wins() {
        let tasks = tasks_of(&[
            create("c1", "1", "Created first").as_slice(),
            &todo_write("w1", json!([{"content": "Written", "status": "in_progress"}])),
            &create("c2", "2", "Created after"),
            &update("u1", json!({"taskId": "1", "status": "completed"})),
        ]
        .concat());
        assert_eq!(
            summary(&tasks),
            vec![("todo-1", "Written", InProgress), ("2", "Created after", Pending)]
        );
    }

    #[test]
    fn sidechain_meta_and_compact_summary_lines_are_skipped() {
        let mut lines: Vec<String> = create("c1", "1", "Main").to_vec();
        for flag in ["isSidechain", "isMeta", "isCompactSummary"] {
            for line in create(&format!("x-{flag}"), "2", flag) {
                let mut entry: Value = serde_json::from_str(&line).unwrap();
                entry[flag] = json!(true);
                lines.push(entry.to_string());
            }
        }
        assert_eq!(summary(&tasks_of(&lines)), vec![("1", "Main", Pending)]);
    }

    #[test]
    fn garbage_lines_and_blocks_are_skipped() {
        let tasks = tasks_of(&[
            "not json".to_string(),
            json!({"type": "assistant", "message": {"content": [
                "a string",
                {"type": "tool_use", "name": CREATE_TOOL},
                {"type": "tool_use", "id": "t", "name": TODO_WRITE_TOOL, "input": {"todos": "no"}},
            ]}})
            .to_string(),
            json!({"type": "user", "message": {"content": "plain"}}).to_string(),
            create("c1", "1", "Read")[0].clone(),
            "{\"type\":\"user\",\"message\":".to_string(),
            create("c1", "1", "Read")[1].clone(),
        ]);
        assert_eq!(summary(&tasks), vec![("1", "Read", Pending)]);
    }

    fn unrelated_lines(call: &str) -> Vec<String> {
        vec![
            json!({"type": "assistant", "message": {"content": [{"type": "text", "text": "I will call TaskCreate next"}]}}).to_string(),
            tool_use(call, "Bash", json!({"command": "ls"})),
            tool_result(call, "README.md", json!({"stdout": "README.md"})),
            json!({"type": "user", "message": {"content": "thanks"}}).to_string(),
            json!({"type": "system", "subtype": "turn_duration"}).to_string(),
        ]
    }

    #[test]
    fn task_lines_among_many_unrelated_ones_give_the_same_list() {
        let spaced_create = "{\"type\": \"assistant\", \"message\": {\"content\": [{\"type\": \"tool_use\", \"id\": \"c2\", \"name\": \"TaskCreate\", \"input\": {\"subject\": \"Write\"}}]}}";
        let spaced_result = "{\"type\": \"user\", \"toolUseResult\": {\"task\": {\"id\": \"2\"}}, \"message\": {\"content\": [{\"type\": \"tool_result\", \"tool_use_id\": \"c2\", \"content\": \"ok\"}]}}";
        let mut lines = Vec::new();
        for (index, pair) in [
            create("c1", "1", "Read").to_vec(),
            vec![spaced_create.to_string(), spaced_result.to_string()],
            update("u1", json!({"taskId": "1", "status": "completed"})).to_vec(),
            todo_write("w1", json!([{"content": "Old", "status": "pending"}])).to_vec(),
            create("c3", "3", "Test").to_vec(),
        ]
        .into_iter()
        .enumerate()
        {
            for round in 0..50 {
                lines.extend(unrelated_lines(&format!("bash-{index}-{round}")));
            }
            let [call, result] = <[String; 2]>::try_from(pair).unwrap();
            lines.push(call);
            lines.extend(unrelated_lines(&format!("between-{index}")));
            lines.push(result);
        }
        assert_eq!(summary(&tasks_of(&lines)), vec![("todo-1", "Old", Pending), ("3", "Test", Pending)]);

        let without_todo_write: Vec<String> =
            lines.into_iter().filter(|line| !line.contains(TODO_WRITE_TOOL) && !line.contains("\"w1\"")).collect();
        assert_eq!(
            summary(&tasks_of(&without_todo_write)),
            vec![("1", "Read", Completed), ("2", "Write", Pending), ("3", "Test", Pending)]
        );
    }

    #[test]
    fn only_task_calls_and_results_awaited_by_one_are_parsed() {
        for line in unrelated_lines("b1") {
            assert!(!can_change_tasks(&line, false), "{line}");
        }
        let bash_result = &unrelated_lines("b1")[2];
        assert!(can_change_tasks(bash_result, true));
        for line in [create("c1", "1", "Read")[0].clone(), update("u1", json!({"taskId": "1"}))[0].clone()] {
            assert!(can_change_tasks(&line, false), "{line}");
        }
    }

    #[test]
    fn the_result_line_task_is_ignored_when_the_line_holds_several_results() {
        let result = json!({"type": "user", "toolUseResult": {"task": {"id": "9", "subject": "Other"}}, "message": {"content": [
            {"type": "tool_result", "tool_use_id": "c1", "content": "Task #1 created successfully: A"},
            {"type": "tool_result", "tool_use_id": "c2", "content": "Task #2 created successfully: B"},
        ]}})
        .to_string();
        let tasks = tasks_of(&[
            json!({"type": "assistant", "message": {"content": [
                {"type": "tool_use", "id": "c1", "name": CREATE_TOOL, "input": {"subject": "A"}},
                {"type": "tool_use", "id": "c2", "name": CREATE_TOOL, "input": {"subject": "B"}},
            ]}})
            .to_string(),
            result,
        ]);
        assert_eq!(summary(&tasks), vec![("1", "A", Pending), ("2", "B", Pending)]);
    }
}
