# SPDX-License-Identifier: GPL-2.0-only
# WebAssembly builds: wsdrcore (+ devourer) + libusb Emscripten WebUSB backend.
cmake_minimum_required(VERSION 3.21)
project(fpv_band_monitor_wasm C CXX)

if(NOT EMSCRIPTEN)
  message(FATAL_ERROR "Configure with emcmake (use scripts/build-wasm.sh or scripts/build-phase0.sh)")
endif()

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

set(WSDR_EXC -fwasm-exceptions -pthread)
add_compile_options(${WSDR_EXC} -msimd128)

set(WSDR_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../third_party/wifi-sdr" CACHE PATH "wifi-sdr root")
add_subdirectory(${WSDR_DIR} wsdr EXCLUDE_FROM_ALL)

option(WSDR_JS_BULKIN "Queue bulk-IN reads from JavaScript" ON)
if(WSDR_JS_BULKIN)
  target_compile_definitions(wsdrcore PUBLIC WSDR_JS_BULKIN)
endif()

set(LIBUSB_PREFIX "" CACHE PATH "Install prefix of Emscripten libusb-1.0.a")

function(add_wsdr_wasm_target name src)
  add_executable(${name}
    ${src}
    ${WSDR_DIR}/web/usb_abort.cpp
  )
  target_compile_options(${name} PRIVATE -O2 -Wall -Wextra)
  target_link_libraries(${name} PRIVATE wsdrcore)
  target_link_directories(${name} PRIVATE ${LIBUSB_PREFIX}/lib)
  target_link_options(${name} PRIVATE
    ${WSDR_EXC}
    -sJSPI
    -lembind
    -sENVIRONMENT=web,worker
    -sMODULARIZE
    -sEXPORT_ES6
    -sINITIAL_MEMORY=256MB
    -sSTACK_SIZE=1MB
    -sDEFAULT_PTHREAD_STACK_SIZE=1MB
    -sPTHREAD_POOL_SIZE=12
    -sEXPORT_NAME=createWsdr
    -Wl,--wrap=libusb_cancel_transfer
    -Wl,--wrap=libusb_submit_transfer
    -Wl,--wrap=libusb_close
    -sEXPORTED_FUNCTIONS=_wsdr_init,_wsdr_cmd,_malloc,_free
    -sEXPORTED_RUNTIME_METHODS=stringToNewUTF8,UTF8ToString,HEAPU8,HEAP32,HEAPF32
  )
  set_target_properties(${name} PROPERTIES SUFFIX ".js")
endfunction()

add_wsdr_wasm_target(phase0_web phase0_web.cpp)
add_wsdr_wasm_target(band_monitor_web band_monitor_web.cpp)
