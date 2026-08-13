import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Dropdown } from "./Dropdown";

/**
 * The behaviour a native `<select>` gave for free.
 *
 * Drawing the list ourselves was the only way to make it match the app, so
 * everything the platform used to handle — keyboard, dismissal, what a screen
 * reader is told — now has to be held up by tests.
 */

const OPTIONS = [
  { value: "", label: "No environment" },
  { value: "env-1", label: "Local", hint: "3" },
  { value: "env-2", label: "Staging" },
];

function setup(value = "", onChange = vi.fn()) {
  const user = userEvent.setup();
  render(<Dropdown label="Active environment" value={value} options={OPTIONS} onChange={onChange} />);
  return { user, onChange, trigger: screen.getByRole("combobox", { name: "Active environment" }) };
}

describe("Dropdown", () => {
  it("shows the selected option's label, not its value", () => {
    const { trigger } = setup("env-1");
    expect(trigger.textContent).toContain("Local");
    expect(trigger.textContent).not.toContain("env-1");
  });

  it("opens on click and reports each choice by name", async () => {
    const { user, trigger } = setup();
    expect(screen.queryByRole("listbox")).toBeNull();

    await user.click(trigger);
    expect(screen.getByRole("listbox")).toBeTruthy();
    expect(screen.getByRole("option", { name: "Local" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "Staging" })).toBeTruthy();
  });

  it("keeps a decorative count out of the option's name", async () => {
    const { user, trigger } = setup();
    await user.click(trigger);
    // The count is on screen, but "Local 3" is not what the option is called.
    expect(screen.getByRole("option", { name: "Local" })).toBeTruthy();
    expect(screen.getByText("3")).toBeTruthy();
  });

  it("marks the current option as selected", async () => {
    const { user, trigger } = setup("env-2");
    await user.click(trigger);
    expect(screen.getByRole("option", { name: "Staging" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(screen.getByRole("option", { name: "Local" }).getAttribute("aria-selected")).toBe(
      "false",
    );
  });

  it("reports the chosen value and closes", async () => {
    const { user, onChange, trigger } = setup();
    await user.click(trigger);
    await user.click(screen.getByRole("option", { name: "Staging" }));

    expect(onChange).toHaveBeenCalledWith("env-2");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("says nothing when the choice is the one already selected", async () => {
    const { user, onChange, trigger } = setup("env-1");
    await user.click(trigger);
    await user.click(screen.getByRole("option", { name: "Local" }));

    // Re-selecting must not look like a change: the environment picker writes
    // to the open collection on every change it is told about.
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("opens with the keyboard and picks with Enter", async () => {
    const { user, onChange, trigger } = setup();
    trigger.focus();

    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("listbox")).toBeTruthy();

    await user.keyboard("{ArrowDown}{Enter}");
    expect(onChange).toHaveBeenCalledWith("env-1");
  });

  it("starts the highlight on what is already selected", async () => {
    const { user, onChange, trigger } = setup("env-2");
    trigger.focus();

    // Opening on the last option and pressing Enter must not jump to the first.
    await user.keyboard("{ArrowDown}{Enter}");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("closes on Escape without choosing", async () => {
    const { user, onChange, trigger } = setup();
    await user.click(trigger);
    await user.keyboard("{Escape}");

    expect(screen.queryByRole("listbox")).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("closes when something outside is clicked", async () => {
    const { user, trigger } = setup();
    await user.click(trigger);
    await user.click(document.body);

    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("cannot be opened while disabled", async () => {
    const user = userEvent.setup();
    render(
      <Dropdown label="Workspace" value="" options={OPTIONS} onChange={vi.fn()} disabled />,
    );

    await user.click(screen.getByRole("combobox", { name: "Workspace" }));
    expect(screen.queryByRole("listbox")).toBeNull();
  });
});
