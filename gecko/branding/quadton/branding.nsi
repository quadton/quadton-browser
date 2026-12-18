# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

# NSIS branding defines for Quadton Browser.
# Milestone 1 ships only our own unsigned per-user installer; these defines
# keep Firefox's helper.exe and uninstaller sources consistent with the brand.

!define BrandFullNameInternal "Quadton Browser"
!define BrandFullName         "Quadton Browser"
!define CompanyName           "Quadton"
!define URLInfoAbout          "https://github.com/quadton/quadton-browser"
!define URLUpdateInfo         "https://github.com/quadton/quadton-browser/releases"
!define HelpLink              "https://github.com/quadton/quadton-browser/issues"

; Kept so upstream installer scripts that reference these defines still compile.
!define OFFICIAL
!define URLStubDownloadX86 "https://github.com/quadton/quadton-browser/releases"
!define URLStubDownloadAMD64 "https://github.com/quadton/quadton-browser/releases"
!define URLStubDownloadAArch64 "https://github.com/quadton/quadton-browser/releases"
!define URLManualDownload "https://github.com/quadton/quadton-browser/releases"
!define URLSystemRequirements "https://github.com/quadton/quadton-browser"
!define Channel "release"

!define CertNameDownload   "Quadton"
!define CertIssuerDownload "Unsigned"

# Dialog units are used so the UI displays correctly with the system's DPI
# settings.
!define PROFILE_CLEANUP_LABEL_TOP "50u"
!define PROFILE_CLEANUP_LABEL_LEFT "22u"
!define PROFILE_CLEANUP_LABEL_WIDTH "175u"
!define PROFILE_CLEANUP_LABEL_HEIGHT "100u"
!define PROFILE_CLEANUP_LABEL_ALIGN "left"
!define PROFILE_CLEANUP_CHECKBOX_LEFT "22u"
!define PROFILE_CLEANUP_CHECKBOX_WIDTH "175u"
!define PROFILE_CLEANUP_BUTTON_LEFT "22u"
!define INSTALL_HEADER_TOP "70u"
!define INSTALL_HEADER_LEFT "22u"
!define INSTALL_HEADER_WIDTH "180u"
!define INSTALL_HEADER_HEIGHT "100u"
!define INSTALL_BODY_LEFT "22u"
!define INSTALL_BODY_WIDTH "180u"
!define INSTALL_INSTALLING_TOP "115u"
!define INSTALL_INSTALLING_LEFT "270u"
!define INSTALL_INSTALLING_WIDTH "150u"
!define INSTALL_PROGRESS_BAR_TOP "100u"
!define INSTALL_PROGRESS_BAR_LEFT "270u"
!define INSTALL_PROGRESS_BAR_WIDTH "150u"
!define INSTALL_PROGRESS_BAR_HEIGHT "12u"

!define PROFILE_CLEANUP_CHECKBOX_TOP_MARGIN "12u"
!define PROFILE_CLEANUP_BUTTON_TOP_MARGIN "12u"
!define PROFILE_CLEANUP_BUTTON_X_PADDING "80u"
!define PROFILE_CLEANUP_BUTTON_Y_PADDING "8u"
!define INSTALL_BODY_TOP_MARGIN "20u"

# Font settings.
!define INSTALL_HEADER_FONT_SIZE 20
!define INSTALL_HEADER_FONT_WEIGHT 600
!define INSTALL_INSTALLING_FONT_SIZE 15
!define INSTALL_INSTALLING_FONT_WEIGHT 600

# UI Colors (COLORREF is 0x00BBGGRR).
!define COMMON_TEXT_COLOR 0x000000
!define COMMON_BACKGROUND_COLOR 0xFFFFFF
!define INSTALL_INSTALLING_TEXT_COLOR 0xFFFFFF
!define PROGRESS_BAR_BACKGROUND_COLOR 0xFFAA00
