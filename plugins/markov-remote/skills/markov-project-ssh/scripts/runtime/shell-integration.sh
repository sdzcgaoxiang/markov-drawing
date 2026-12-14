# Run only inside the remote interactive session. Startup files remain user-owned.
case "${SHELL##*/}" in
bash)
    exec "$SHELL" -c 'exec "$SHELL" --rcfile <(cat) -i </dev/tty' <<'BASH_RC'
[ ! -r /etc/profile ] || . /etc/profile
for _mk_profile in ~/.bash_profile ~/.bash_login ~/.profile; do
    if [ -r "$_mk_profile" ]; then . "$_mk_profile"; break; fi
done
_mk_time() { local t; t=$(date +%s.%N); case "$t" in *[!0-9.]*) date +%s ;; *) printf %s "$t";; esac; }
_mk_start() { printf '\033]777;mk-SESSION_ID;start;%s\007' "${EPOCHREALTIME:-$(_mk_time)}"; }
_mk_prompt() {
    local previous=$?
    printf '\033]777;mk-SESSION_ID;prompt;%s;%s;%s\007' "${EPOCHREALTIME:-$(_mk_time)}" "$(printf %s "$PWD" | base64 | tr -d '\r\n')" "$previous"
    return "$previous"
}
if [[ $(declare -p PROMPT_COMMAND 2>/dev/null) == 'declare -a '* ]]; then
    PROMPT_COMMAND=(_mk_prompt "${PROMPT_COMMAND[@]}")
else
    PROMPT_COMMAND="_mk_prompt${PROMPT_COMMAND:+; $PROMPT_COMMAND}"
fi
PS0='$(_mk_start)'"${PS0-}"
BASH_RC
    ;;
zsh)
    d=$(mktemp -d) || exit 1
    trap 'rm -f "$d/.zshrc" "$d/.zshenv" "$d/.zprofile"; rmdir "$d"' EXIT
    export MK_ZDOTDIR="${ZDOTDIR:-$HOME}"
    for f in .zshenv .zprofile; do
        printf '[ ! -r "$MK_ZDOTDIR/%s" ] || . "$MK_ZDOTDIR/%s"\n' "$f" "$f" > "$d/$f"
    done
    cat > "$d/.zshrc" <<'ZSH_RC'
ZDOTDIR=$MK_ZDOTDIR
unset MK_ZDOTDIR
[[ ! -r "$ZDOTDIR/.zshrc" ]] || source "$ZDOTDIR/.zshrc"
zmodload zsh/datetime
autoload -Uz add-zsh-hook
_mk_start() { printf '\033]777;mk-SESSION_ID;start;%s\007' "$EPOCHREALTIME"; }
_mk_prompt() { local previous=$?; printf '\033]777;mk-SESSION_ID;prompt;%s;%s;%s\007' "$EPOCHREALTIME" "$(printf %s "$PWD" | base64 | tr -d '\r\n')" "$previous"; return "$previous"; }
add-zsh-hook preexec _mk_start
add-zsh-hook precmd _mk_prompt
ZSH_RC
    ZDOTDIR="$d" "$SHELL" -il ;;
*) exec "${SHELL:-/bin/sh}" -l ;;
esac
