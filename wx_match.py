import re

from engine import ADD, CANCEL, CHANGE, DECREASE, KEEP, PRODUCT, QTY, REF, normalized


def orderlike(content):
    from linking import instruction

    if len(content) <= 100 and instruction(content):
        return True
    if len(content) > 2400:
        return any(
            orderlike(content[i : i + 2400]) for i in range(0, len(content), 2400)
        )
    t = normalized(content)
    has_qty = bool(QTY.search(t))
    has_name = bool(PRODUCT.search(t))
    change = any(pattern.search(t) for pattern in (CHANGE, CANCEL, ADD, DECREASE, KEEP))
    return (
        has_qty
        and (
            has_name
            or change
            or bool(re.search("送货|要|订购|采购|订单|订货|下单|明早|明天送", t))
        )
    ) or (change and (has_name or bool(REF.search(t))))
