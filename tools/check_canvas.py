"""Offline browser test. Requires a built UI, Python Playwright, Chromium and FFmpeg."""
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
IMAGE, VIDEO, MEDIA = "/api/image", "/api/video", "/api/media/"


def test_canvas(page, directory):
    errors, posts, delayed = [], [], []
    states = {}
    access = 7
    page.on("pageerror", lambda error: errors.append(str(error)))

    # Accelerate polling separately from elapsed time. Do not advance auth timers.
    page.add_init_script("""
        const now = Date.now, delay = window.setTimeout;
        Date.now = () => now() + Number(sessionStorage.getItem('testOffset'));
        window.setTimeout = (fn, ms, ...rest) =>
          delay(fn, [3000,5000,6000,12000,15000].includes(ms) ? 160 : ms, ...rest);

    """)

    def fixture(route):
        req = route.request
        path = urlsplit(req.url).path
        if path == "/":
            return route.fulfill(path=ROOT / "dist/index.html")
        if path.startswith("/assets/"):
            return route.fulfill(path=ROOT / "dist" / path[1:])
        if path == "/api/auth/me":
            user = {"id": "u1", "email": "studio@example.test", "role": "user", "access": access}
            return route.fulfill(json={"user": user})
        if path in [IMAGE, VIDEO] and req.method == "POST":
            posts.append(req.post_data_json)
            uid = f"task_{len(posts)}"
            states[uid] = "queued"
            result = {"id": uid, "status": "queued"}
            if len(posts) == 1:
                assert posts[0]["async"] is True
                delayed.append((route, result))
                return
            return route.fulfill(json=result)
        if path.startswith(MEDIA):
            return route.fulfill(path=directory / Path(path).name)
        if "/task_" in path:
            assert req.method == "GET"
            uid = path.split("/")[-1]
            status = states[uid]
            if isinstance(status, int):
                return route.fulfill(status=status, json={"error": "temporary"})
            prompt = posts[int(uid[5:]) - 1]["prompt"]
            result = {"id": uid, "prompt": prompt, "status": status}
            if status == "failed":
                result["error"] = "Generation failed"
            if status == "completed":
                url = MEDIA + ("video.webm" if path.startswith(VIDEO) else "image.png")
                result.update(url=url, status="succeeded")
            return route.fulfill(json=result)
        route.abort()

    page.route("**/*", fixture)
    page.goto("https://studio.test/")
    page.click(".canvas-entry")
    page.click('[data-example="1"]')
    with page.expect_request(lambda req: req.method == "POST" and urlsplit(req.url).path == IMAGE):
        page.click(".mc-submit")
    expect(page.locator('[data-phase="connecting"] .mc-breathe')).to_be_visible()
    route, first = delayed.pop()
    route.fulfill(json=first)
    expect(page.locator('[data-phase="queued"]')).to_have_count(1)

    page.click("[data-cmd=video]")
    prompt = page.locator(".mc-dock textarea")
    prompt.fill("A sailboat at sunset")
    page.select_option(".mc-duration", "12")
    page.select_option(".mc-ratio", "21:9")
    page.set_input_files(".mc-dock input", directory / "image.png")
    expect(page.locator(".mc-ref")).to_be_visible()
    page.click(".mc-submit")
    expect(page.locator('[data-phase="queued"]')).to_have_count(2)
    assert posts[1]["size"] == "21:9" and posts[1]["duration"] == 12
    assert posts[1]["reference_image"].startswith("data:image/")

    page.evaluate("sessionStorage.setItem('testOffset', '985000')")
    states["task_1"] = "processing"
    expect(page.locator('[data-phase="generating"] .mc-time')).to_have_text(re.compile("^16:"))
    page.click("[data-phase=queued] [data-cmd=pause]")
    expect(page.locator("[data-phase=paused]")).to_have_count(1)
    prompt.fill("Draft video")
    page.click("[data-cmd=image]")
    prompt.fill("Draft image")
    page.click("[data-phase=generating] [data-cmd=open]")
    expect(page.locator(".mc-inline .mc-breathe")).to_be_visible()
    page.click(".mc-inline")
    expect(prompt).to_have_value("Draft image")
    page.click("[data-cmd=video]")
    expect(prompt).to_have_value("Draft video")
    assert page.url.endswith("#canvas")
    page.reload()
    expect(page.locator("[data-phase=paused]")).to_be_visible()
    expect(page.locator("[data-phase=generating]")).to_be_visible()
    page.click("[data-cmd=resume]")
    expect(page.locator("[data-phase=queued]")).to_have_count(1)

    states["task_1"] = 503
    expect(page.locator("[data-phase=retrying]")).to_have_count(1)
    expect(page.locator("[data-phase=paused]")).to_have_count(1)
    states["task_1"] = states["task_2"] = "completed"
    page.click("[data-cmd=resume]")
    expect(page.locator("[data-phase=done]")).to_have_count(2)
    for tag in ("img", "video"):
        page.locator(f".mc-preview:has({tag})").click()
        expect(page.locator(f"dialog.mc-lightbox {tag}")).to_be_visible()
        page.keyboard.press("Escape")
    page.click("[data-cmd=animate]")
    expect(page.locator("[data-cmd=video]")).to_have_attribute("aria-pressed", "true")
    expect(page.locator(".mc-ref")).to_be_visible()
    page.click("[data-cmd=image]")
    expect(page.locator(".mc-ref")).not_to_be_visible()
    page.click("[data-cmd=video]")
    expect(page.locator(".mc-ref")).to_be_visible()
    page.locator("[data-cmd=reuse]").first.click()
    assert prompt.input_value() and len(posts) == 2

    page.click(".mc-submit")
    expect(page.locator("[data-phase=queued]")).to_have_count(1)
    states["task_3"] = "failed"
    expect(page.locator("[data-phase=failed]")).to_have_count(1)
    for width in (320, 390, 768):
        page.set_viewport_size({"width": width, "height": 840})
        page.click("[data-cmd=fit]")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    # A change in permissions also restricts cached results and the handoff action.
    for access, allowed, blocked in ((2, "image", "video"), (4, "video", "image")):
        page.reload()
        expect(page.locator(f"[data-cmd={allowed}]")).to_be_enabled()
        expect(page.locator(f"[data-cmd={blocked}]")).to_be_disabled()
        expect(page.locator("[data-cmd=animate]")).to_have_count(0)
        expect(page.locator("[data-phase=done]")).to_have_count(1)
    access = 1
    page.reload()
    expect(page.locator(".conversation")).to_be_visible()
    expect(page.locator(".canvas-entry")).to_have_count(0)
    assert len(posts) == 3 and not errors, errors


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
        path = Path(tmp)
        for name in ("video.webm", "image.png"):
            subprocess.run([
                "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=c=blue:s=64x64:d=1",
                "-threads", "1", "-frames:v", "1", str(path / name),
            ], check=True)
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        test_canvas(browser.new_page(locale="zh-CN"), path)
        browser.close()
        print("Canvas checks passed")
