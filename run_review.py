"""Run the round-two demo with a fresh in-project store and a free loopback port."""
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent / "tests"))
from demo_session import running_demo


if __name__ == "__main__":
    with running_demo() as demo:
        print("独立模拟库 · 本次演练入口", flush=True)
        print(demo.url + "/dispatch.html?tab=link", flush=True)
        print("选择「回单交班」→「新建两单演练」。需要留存时先导出交班簿。")
        try:
            input("按回车结束本次服务并清除本次临时库。")
        except (EOFError, KeyboardInterrupt):
            pass
