#!/usr/bin/env python3
"""Generates internal/apidoc/routes_gen.go from the handlers' Routes functions.

For each registered route it records the handler, the permissions in its middleware, the
query parameters the handler reads, and the request and response types of its web.Body or
web.Tx call. The Go side reflects those types into OpenAPI schemas. Run from services/api:
    python3 tools/gen_routes.py && go run ./cmd/openapi
"""
import os, re, sys

ROOT = "internal"
MODULE = "github.com/wedeliver01/business-os/services/api/internal/"
B = "/api/v1/businesses/{businessID}"

route_re = re.compile(r'r\.(?:With\(((?:[^()]|\([^()]*\))*)\)\.)?(Get|Post|Put|Patch|Delete)\("([^"]*)", h\.(\w+)(?:\([^)]*\))?\)')
assign_re = re.compile(r'(\w+(?:\s*,\s*\w+)*)\s*:=\s*(authz\.Require\(authz\.\w+\)(?:\s*,\s*authz\.Require\(authz\.\w+\))*)')
call_re = re.compile(r'web\.(Body|Tx)\(h\.db, w, r, ([\w.]+), func\(ctx context\.Context, tx pgx\.Tx, p \*authz\.Principal(?:, in ([^)]*?))?\) \(([^,]+), error\)')
query_re = re.compile(r'web\.Q(Date|UUID|Int|String)\(r, "(\w+)"')
query_raw_re = re.compile(r'r\.URL\.Query\(\)\.Get\("(\w+)"\)')
form_re = re.compile(r'r\.FormValue\("(\w+)"\)')

def perms_in(expr, vars_):
    out = []
    for tok in re.findall(r'authz\.(\w+)\)|\b(\w+)\b', expr):
        name, var = tok
        if name:
            out.append(name)
        elif var in vars_:
            out.extend(vars_[var])
    return out

def qualify(t, pkg, known):
    t = t.strip().lstrip("*")
    if t in ("any", "", "error"):
        return None
    def q(m):
        ident = m.group(0)
        return ident
    # qualify bare exported identifiers not preceded by a dot
    parts = re.split(r'([\[\],\s*])', t)
    res = []
    prev = ""
    for p in parts:
        if re.fullmatch(r'[A-Za-z_]\w*(\.\w+)?', p or "-"):
            if "." in p:
                res.append(p)
            elif p[0].isupper():
                if p not in known.get(pkg, set()):
                    return None
                res.append(pkg + "." + p)
            elif p in BUILTIN or p in ("map", "any"):
                res.append(p)
            else:
                return None  # unexported, so the generator cannot name it
        else:
            res.append(p.replace("*", ""))
    return "".join(res)

BUILTIN = {"string", "bool", "int", "int64", "int32", "float64"}

def inline_struct(body, pattern=r'var in struct \{\n(.*?)\n\t\}'):
    """Returns a Go anonymous struct type for an inline request struct whose fields use builtins only."""
    m = re.search(pattern, body, re.S)
    if not m:
        return None
    fields = []
    for line in m.group(1).splitlines():
        if not line.strip():
            continue
        fm = re.match(r'\s*(\w+)\s+(\*?(?:\[\])?\w+)\s+(`[^`]*`)', line)
        if not fm or fm.group(2).lstrip("*[]") not in BUILTIN:
            return None
        fields.append("%s %s %s" % fm.groups())
    return "struct{ " + "; ".join(fields) + " }"

def direct(op, body, src, pkg, known):
    """Handlers that decode and respond themselves instead of through web.Body or web.Tx."""
    if "httpx.Decode(r, &in)" in body:
        vm = re.search(r'var in (\w+)\n', body)
        if vm:
            op["inT"] = qualify(vm.group(1), pkg, known)
        else:
            op["inline_in"] = inline_struct(body)
    if "WriteHeader(http.StatusNoContent)" in body:
        op["status"] = 204
    jm = re.search(r'httpx\.JSON\(w, http\.Status(\w+)(?:, (\w+)\))?', body)
    if jm:
        op["status"] = {"Accepted": 202, "OK": 200, "Created": 201}[jm.group(1)]
        vm = jm.group(2) and re.search(r'\b%s := (\w+)\{' % re.escape(jm.group(2)), body)
        if vm:
            op["outT"] = qualify(vm.group(1), pkg, known)
    fm = re.search(r'h\.finish\(w, r, [^,]+, (?:err|nil), http\.Status(\w+)\)', body)
    if fm:
        op["status"] = {"OK": 200, "Created": 201}[fm.group(1)]
        op["outT"] = qualify("AuthResult", pkg, known)
    rm = re.search(r'httpx\.Respond\(w, r, (\d+), (.*?), err\)', body)
    if rm:
        op["status"] = int(rm.group(1))
        lm = re.match(r'httpx\.List\[(\w+)\]', rm.group(2))
        if lm:
            op["outT"] = "httpx.List[%s]" % qualify(lm.group(1), pkg, known)
        else:
            am = re.search(r'\b%s, err :?= h\.svc\.(\w+)\(' % re.escape(rm.group(2)), body)
            if am:
                sm = re.search(r'^func \(s \*Service\) %s\([^)]*\) \(\*?(\w+), error\)' % am.group(1), src, re.M)
                if sm:
                    op["outT"] = qualify(sm.group(1), pkg, known)

def exported_types(pkgdir):
    names = set()
    for f in os.listdir(pkgdir):
        if f.endswith(".go") and not f.endswith("_test.go"):
            src = open(os.path.join(pkgdir, f)).read()
            names.update(re.findall(r'^type ([A-Z]\w*)', src, re.M))
    return names

def main():
    ops = []
    known = {}
    pkgs = sorted(d for d in os.listdir(ROOT) if os.path.isdir(os.path.join(ROOT, d)) and d not in ("platform", "server", "testkit", "apidoc"))
    for pkg in pkgs:
        known[pkg] = exported_types(os.path.join(ROOT, pkg))
    known["httpx"] = {"List"}
    for pkg in pkgs:
        src = ""
        for f in sorted(os.listdir(os.path.join(ROOT, pkg))):
            if f.endswith(".go") and not f.endswith("_test.go"):
                src += open(os.path.join(ROOT, pkg, f)).read() + "\n"
        funcs = {}
        for m in re.finditer(r'^func \(h \*Handler\) (\w+)\(([^)]*)\)[^{]*\{\n(.*?)^\}', src, re.M | re.S):
            funcs[m.group(1)] = m.group(3)
        helpers = {m.group(1): m.group(2) for m in re.finditer(r'^func (\w+)\(r \*http\.Request[^)]*\)[^{]*\{\n(.*?)^\}', src, re.M | re.S)}
        for kind in ("PublicRoutes", "UserRoutes", "Routes", "AdminRoutes"):
            body = funcs.get(kind)
            if body is None:
                continue
            if kind == "AdminRoutes":
                prefix = "/api/v1/admin"
            elif pkg == "identity" or (pkg == "business" and kind == "UserRoutes") or kind == "PublicRoutes":
                prefix = "/api/v1"
            else:
                prefix = B
            public = kind == "PublicRoutes"
            vars_ = {}
            for am in assign_re.finditer(body):
                names = [n.strip() for n in am.group(1).split(",")]
                values = re.findall(r'authz\.Require\(authz\.(\w+)\)', am.group(2))
                for n, v in zip(names, values):
                    vars_[n] = [v]
            for rm in route_re.finditer(body):
                with_expr, method, path, handler = rm.groups()
                perms = perms_in(with_expr or "", vars_)
                hbody = funcs.get(handler, "")
                dm = re.search(r'^\s*h\.(\w+)\(w, r[,)]', hbody, re.M)
                if dm and len(hbody.strip().splitlines()) <= 2 and dm.group(1) in funcs:
                    hbody = funcs[dm.group(1)]
                full = (prefix + path).rstrip("/") or "/"
                op = dict(method=method.upper(), path=full, pkg=pkg, handler=handler, perms=perms, public=public,
                          status=200, body=hbody, inT=None, outT=None, query=[], multipart=False, anon_in=False)
                cm = call_re.search(hbody)
                if cm:
                    st = cm.group(2)
                    op["status"] = {"http.StatusNoContent": 204, "http.StatusCreated": 201, "http.StatusOK": 200}.get(st, int(st) if st.isdigit() else 200)
                    if cm.group(3):
                        inspec = cm.group(3).strip()
                        if inspec.startswith("struct"):
                            op["inline_in"] = inline_struct(inspec, r'struct \{\n(.*?)\n\t\}')
                            op["anon_in"] = op["inline_in"] is None
                        else:
                            op["inT"] = qualify(inspec.split(None, 1)[1] if " " in inspec else inspec, pkg, known)
                    op["outT"] = qualify(cm.group(4), pkg, known)
                    if op["inT"] is None and "httpx.Decode(r, &in)" in hbody:
                        vm = re.search(r'var in (\w+)\n', hbody)
                        op["inT"] = qualify(vm.group(1), pkg, known) if vm else None
                        op["inline_in"] = None if vm else inline_struct(hbody)
                        op["anon_in"] = op["inT"] is None and op["inline_in"] is None
                else:
                    direct(op, hbody, src, pkg, known)
                    if method == "Delete" and op["status"] == 200:
                        op["status"] = 204
                seen = set()
                for name, hb in helpers.items():
                    if re.search(r'\b%s\(r\b' % name, hbody):
                        hbody += "\n" + hb
                for lm in re.finditer(r'range \[\]string\{([^}]*)\}', hbody):
                    kind_ = "uuid" if re.search(r'web\.QUUID\(r, k\)', hbody) else "string"
                    for k in re.findall(r'"(\w+)"', lm.group(1)):
                        if k not in seen:
                            seen.add(k); op["query"].append((k, kind_))
                for qm in query_re.finditer(hbody):
                    if qm.group(2) not in seen:
                        seen.add(qm.group(2)); op["query"].append((qm.group(2), qm.group(1).lower()))
                for qm in query_raw_re.finditer(hbody):
                    if qm.group(1) not in seen:
                        seen.add(qm.group(1)); op["query"].append((qm.group(1), "string"))
                if "ReadUpload" in hbody:
                    op["multipart"] = True
                    op["form"] = list(dict.fromkeys(form_re.findall(hbody)))
                ops.append(op)
    # Imports
    used = set()
    for op in ops:
        for t in (op["inT"], op["outT"]):
            if t:
                used.update(re.findall(r'\b([a-z]\w*)\.', t))
    lines = ["// Code generated by tools/gen_routes.py from the handlers' Routes functions. DO NOT EDIT.", "",
             "package apidoc", "", "import ("]
    used.add("authz")
    for u in sorted(used):
        path = MODULE + ("platform/" + u if u in ("httpx", "authz") else u)
        lines.append('\t"%s"' % path)
    lines += [")", "", "var generated = []Op{"]
    for op in sorted(ops, key=lambda o: (o["path"], o["method"])):
        parts = ['Method: "%s"' % op["method"], 'Path: "%s"' % op["path"], 'Tag: "%s"' % op["pkg"], 'Handler: "%s"' % op["handler"],
                 "Status: %d" % op["status"]]
        if op["public"]:
            parts.append("Public: true")
        if op["perms"]:
            parts.append("Permissions: []authz.Permission{%s}" % ", ".join("authz." + p for p in op["perms"]))
        if op["query"]:
            parts.append("Query: []Param{%s}" % ", ".join('{"%s", "%s"}' % q for q in op["query"]))
        if op["inT"]:
            parts.append("In: typeOf[%s]()" % op["inT"])
        elif op.get("inline_in"):
            parts.append("In: typeOf[%s]()" % op["inline_in"])
        elif op["anon_in"] or op["method"] in ("POST", "PUT", "PATCH") and not op["multipart"] and ("httpx.Decode" in op["body"] or "web.Body" in op["body"]):
            parts.append("AnyIn: true")
        if op["outT"]:
            parts.append("Out: typeOf[%s]()" % op["outT"])
        if op["multipart"]:
            parts.append("Multipart: []string{%s}" % ", ".join('"%s"' % f for f in ["file"] + op.get("form", [])))
        lines.append("\t{" + ", ".join(parts) + "},")
    lines.append("}")
    os.makedirs("internal/apidoc", exist_ok=True)
    open("internal/apidoc/routes_gen.go", "w").write("\n".join(lines) + "\n")
    import subprocess
    subprocess.run(["gofmt", "-w", "internal/apidoc/routes_gen.go"], check=True)
    print(len(ops), "operations")

main()
