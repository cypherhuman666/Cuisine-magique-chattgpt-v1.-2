cmake_minimum_required(VERSION 3.22.1)

project(cuisine_ai LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)

set(LLAMA_BUILD_TESTS OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_TOOLS OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_SERVER OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_APP OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_COMMON ON CACHE BOOL "" FORCE)
set(LLAMA_BUILD_MTMD ON CACHE BOOL "" FORCE)
set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)
set(GGML_NATIVE OFF CACHE BOOL "" FORCE)
set(GGML_OPENMP OFF CACHE BOOL "" FORCE)
set(GGML_VULKAN OFF CACHE BOOL "" FORCE)
set(MTMD_VIDEO OFF CACHE BOOL "" FORCE)

if(NOT DEFINED LLAMA_SOURCE_DIR)
    set(LLAMA_SOURCE_DIR "${CMAKE_CURRENT_LIST_DIR}/../../../../../native/llama.cpp")
endif()
set(LLAMA_SOURCE "${LLAMA_SOURCE_DIR}")
if(NOT EXISTS "${LLAMA_SOURCE}/CMakeLists.txt")
    message(FATAL_ERROR "llama.cpp must be checked out at ${LLAMA_SOURCE}")
endif()

add_subdirectory("${LLAMA_SOURCE}" "${CMAKE_CURRENT_BINARY_DIR}/llama.cpp")

add_library(cuisine_ai SHARED local_ai.cpp)
target_include_directories(cuisine_ai PRIVATE
    "${LLAMA_SOURCE}/include"
    "${LLAMA_SOURCE}/common"
    "${LLAMA_SOURCE}/tools/mtmd"
)
target_link_libraries(cuisine_ai PRIVATE llama-common mtmd llama log android)
