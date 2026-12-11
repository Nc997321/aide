__aide_readline_submit() {
    if __aide_submit_prose "$READLINE_LINE"; then
        READLINE_LINE=
        READLINE_POINT=0
    fi
}

if [ "${BASH_VERSINFO[0]}" -ge 4 ]; then
    # Preserve the existing prompt hooks, including Bash's array form.
    # __aide_emit_exit goes first: it must read $? before user hooks can change it.
    if [[ $(declare -p PROMPT_COMMAND 2>/dev/null) == 'declare -a '* ]]; then
        PROMPT_COMMAND=(__aide_emit_exit "${PROMPT_COMMAND[@]}" __aide_render_prose)
    elif [ -n "$PROMPT_COMMAND" ]; then
        PROMPT_COMMAND="__aide_emit_exit"$'\n'"$PROMPT_COMMAND"$'\n'"__aide_render_prose"
    else
        PROMPT_COMMAND="__aide_emit_exit"$'\n'"__aide_render_prose"
    fi
    for __aide_keymap in emacs-standard vi-insert vi-command; do
        bind -m "$__aide_keymap" -x '"\e[27;9;13~":__aide_readline_submit'
        bind -m "$__aide_keymap" '"\e[27;9;14~":accept-line'
        bind -m "$__aide_keymap" '"\C-m":"\e[27;9;13~\e[27;9;14~"'
    done
    unset __aide_keymap
fi
