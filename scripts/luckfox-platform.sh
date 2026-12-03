# Sourced by the host entry points. Inside the Debian chroot this returns false.
is_luckfox_buildroot() {
    local model
    [[ -r /proc/device-tree/model && -r /etc/os-release ]] || return 1
    model=$(tr -d '\0' </proc/device-tree/model)
    [[ "$model" == "Luckfox Lyra Zero W" ]] &&
        ( . /etc/os-release; [[ "${ID:-}" == buildroot ]] )
}
