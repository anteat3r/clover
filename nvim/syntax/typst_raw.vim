if exists("b:current_syntax")
  finish
endif

" Ultra-lightweight syntax covering only raw backticks & fenced code blocks
" (tinymist LSP semantic tokens handle all other Typst highlighting asynchronously)
syn region typstRawInline start=/`/ end=/`/ oneline keepend
syn region typstRawBlock start=/```/ end=/```/ keepend
syn sync minlines=60

hi def link typstRawInline PreProc
hi def link typstRawBlock PreProc

let b:current_syntax = "typst_raw"
