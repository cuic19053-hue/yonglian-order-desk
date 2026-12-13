import re

from engine import ADD, CANCEL, CHANGE, PRODUCT, QTY, REF, normalized


def orderlike(content):
    if len(content) > 2400:
        return any(orderlike(line[:2400]) for line in content.splitlines())
    t = normalized(content)
    has_qty = bool(QTY.search(t))
    has_name = bool(PRODUCT.search(t))
    change = bool(CHANGE.search(t) or CANCEL.search(t) or ADD.search(t))
    return (
        has_qty
        and (
            has_name
            or change
            or bool(re.search("送货|要|订购|采购|订单|订货|下单|明早|明天送", t))
        )
    ) or (change and (has_name or bool(REF.search(t))))
