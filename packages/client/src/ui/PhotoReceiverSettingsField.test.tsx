// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { PhotosReceiver } from "@zashiki/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PhotoReceiverSettingsField } from "./PhotoReceiverSettingsField.js";

afterEach(cleanup);

const OPEN: PhotosReceiver = {
  t: "photos.receiver",
  state: "open",
  url: "http://100.64.0.1:8890/api/photos",
  token: "tok",
};

function show(
  receiver: PhotosReceiver | null,
  shortcutUrl: string | null = "https://www.icloud.com/shortcuts/abc",
) {
  const onSetEnabled = vi.fn();
  const onRenewToken = vi.fn();
  render(
    <PhotoReceiverSettingsField
      receiver={receiver}
      shortcutUrl={shortcutUrl}
      onSetEnabled={onSetEnabled}
      onRenewToken={onRenewToken}
    />,
  );
  return { onSetEnabled, onRenewToken };
}

const codes = () => screen.queryAllByRole("img");

describe("PhotoReceiverSettingsField", () => {
  it("is off and shows no codes until turned on", () => {
    const { onSetEnabled } = show(null);
    const toggle = screen.getByRole("checkbox");
    expect((toggle as HTMLInputElement).checked).toBe(false);
    expect(codes()).toEqual([]);
    fireEvent.click(toggle);
    expect(onSetEnabled).toHaveBeenCalledWith(true);
  });

  it("says it is waiting for Tailscale, without codes, when the Mac has no Tailscale address", () => {
    show({ t: "photos.receiver", state: "no_tailscale" });
    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(
      true,
    );
    expect(screen.getByRole("status").textContent).not.toBe("");
    expect(codes()).toEqual([]);
  });

  it("shows the Shortcut's code and the setup code while receiving", () => {
    show(OPEN);
    expect(codes()).toHaveLength(2);
    expect(screen.getByText(/100\.64\.0\.1:8890/)).toBeTruthy();
  });

  it("shows only the setup code while the Shortcut has no link", () => {
    show(OPEN, null);
    expect(codes()).toHaveLength(1);
  });

  it("renews the token only on a second click", () => {
    const { onRenewToken } = show(OPEN);
    const renew = document.querySelector(
      ".photo-receiver-renew",
    ) as HTMLElement;
    fireEvent.click(renew);
    expect(onRenewToken).not.toHaveBeenCalled();
    fireEvent.click(renew);
    expect(onRenewToken).toHaveBeenCalledTimes(1);
  });
});
