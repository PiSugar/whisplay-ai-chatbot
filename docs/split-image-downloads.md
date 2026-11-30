# Join and extract split images

Download all the numbered parts and both checksum files for one image from the same GitHub release. Keep them in a new folder. For example, the v2.5.6 Pi 5 Offline (HAT) download consists of:

- `whisplay-pi5-offline.img.gz.part-01` through `whisplay-pi5-offline.img.gz.part-05`
- `whisplay-pi5-offline.img.gz.parts.sha256` for the individual parts
- `whisplay-pi5-offline.img.gz.sha256` for the joined archive

For Pi 5 Offline Plus (HAT+), use `whisplay-pi5-offline-plus.img.gz` as the archive name. For other releases, use the archive name and number of parts shown in the release assets. The parts are consecutive byte ranges of one compressed file. Verify them, join them in numeric order, and verify the joined file before extracting it. If either checksum step fails, download the affected files again. Allow space for the downloaded parts, the joined archive, and the extracted `.img`.

## Windows

Open PowerShell in the download folder. Set `$archive` to the name of your image archive and run this block:

```powershell
& {
    $ErrorActionPreference = 'Stop'
    $archive = 'whisplay-pi5-offline.img.gz'
    $parts = Get-Content -LiteralPath "$archive.parts.sha256" | ForEach-Object {
        $hash, $part = $_ -split '\s+', 2
        if ((Get-FileHash -LiteralPath $part -Algorithm SHA256).Hash -ne $hash) {
            throw "Checksum failed for $part"
        }
        $part
    }

    $output = [IO.File]::Create((Join-Path (Get-Location).Path $archive))
    try {
        foreach ($part in ($parts | Sort-Object)) {
            $inputStream = [IO.File]::OpenRead((Join-Path (Get-Location).Path $part))
            try { $inputStream.CopyTo($output) } finally { $inputStream.Dispose() }
        }
    } finally {
        $output.Dispose()
    }

    $expected = (Get-Content -LiteralPath "$archive.sha256" -TotalCount 1) -split '\s+', 2
    if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $expected[0]) {
        throw "Checksum failed for $archive"
    }
    "$archive verified"
}
```

After PowerShell reports that the archive is verified, open the joined `.img.gz` or `.img.xz` in [7-Zip](https://www.7-zip.org/) and extract the `.img` file.

## macOS

Open Terminal in the download folder. Set `archive` to the name of your image archive and run:

```sh
archive=whisplay-pi5-offline.img.gz
shasum -a 256 -c "$archive.parts.sha256" &&
  cat "$archive".part-[0-9][0-9] > "$archive" &&
  shasum -a 256 -c "$archive.sha256" &&
  gzip -dc "$archive" > "${archive%.gz}"
```

For a split `.img.xz` release, set `archive` to the `.img.xz` name and replace the last line with `xz -dc "$archive" > "${archive%.xz}"`. If `xz` is missing, install it with `brew install xz` using Homebrew.

## Linux

Open a terminal in the download folder. Set `archive` to the name of your image archive and run:

```sh
archive=whisplay-pi5-offline.img.gz
sha256sum -c "$archive.parts.sha256" &&
  cat "$archive".part-[0-9][0-9] > "$archive" &&
  sha256sum -c "$archive.sha256" &&
  gzip -dc "$archive" > "${archive%.gz}"
```

For a split `.img.xz` release, set `archive` to the `.img.xz` name and replace the last line with `xz -dc "$archive" > "${archive%.xz}"` (provided by the `xz-utils` package on Debian and Ubuntu).

Flash the extracted `.img` with [Raspberry Pi Imager](https://www.raspberrypi.com/software/) using **Use custom**.
